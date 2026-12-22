-- Manual upgrade only. Review the current RPC bodies first. Run as their owner.
-- A mismatch aborts the whole transaction. Do not substitute the old depart_id RPC.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Preserve the site's live pricing, capacity, and doctor_id logic.
DO $upgrade$
DECLARE
    body text;
    revised text;
BEGIN
    body := pg_get_functiondef('public.create_appointment_with_booking_lock(jsonb)'::regprocedure);
    IF body LIKE '%APPOINTMENT_DEPARTMENT_INVALID%' OR body NOT LIKE '%p_appointment%' THEN
        RAISE EXCEPTION 'Review the deployed doctor-scoped booking function before upgrading';
    END IF;
    IF body LIKE '%APPOINTMENT_USER_UNAVAILABLE%' THEN
        -- The site may already have the requested lock. Refuse an ambiguous order.
        IF body !~* 'FROM\s+public\."user"[^;]*FOR UPDATE[^;]*;[^;]*APPOINTMENT_USER_UNAVAILABLE'
           OR position('APPOINTMENT_USER_UNAVAILABLE' in body) >
              position('FOR UPDATE OF doctor' in body) THEN
            RAISE EXCEPTION 'Confirm existing patient lock precedes doctor and schedule locks';
        END IF;
    ELSE
        revised := regexp_replace(body, '(^|\n)BEGIN[[:space:]]*\n', $lock$
BEGIN
    -- account-deletion: owner lock
    PERFORM 1 FROM public."user"
    WHERE user_id = (p_appointment ->> 'user_id')::bigint AND is_active = 'active'
    FOR UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'APPOINTMENT_USER_UNAVAILABLE'; END IF;
$lock$);
        IF revised = body THEN RAISE EXCEPTION 'Review booking lock order'; END IF;
        EXECUTE revised;
    END IF;

    -- Keep cancelling detached visits but never emit a public notification for one.
    body := pg_get_functiondef('public.toggle_doctor_booking(bigint,date)'::regprocedure);
    IF body NOT LIKE '%account-deletion: recipients%' THEN
        revised := regexp_replace(body, 'FROM cancelled\s+RETURNING notification_id, user_id, data',
            'FROM cancelled WHERE cancelled.user_id IS NOT NULL /* account-deletion: recipients */
        RETURNING notification_id, user_id, data');
        IF revised = body THEN RAISE EXCEPTION 'Review doctor suspension notification logic'; END IF;
        IF position('FOR UPDATE OF appointment' in revised) = 0 THEN
            RAISE EXCEPTION 'Review suspension lock order';
        END IF;
        EXECUTE replace(revised, 'FOR UPDATE OF appointment',
            'ORDER BY appointment.appointment_id FOR UPDATE OF appointment');
    END IF;

    -- Avoid appointment -> doctor vs doctor -> appointment deadlock during approval.
    body := pg_get_functiondef('public.approve_appointment_with_lock(bigint,bigint)'::regprocedure);
    IF body NOT LIKE '%account-deletion: doctor first%' THEN
        revised := regexp_replace(body, 'SELECT \*\s+INTO v_appointment\s+FROM public.appointment', $approval$
    -- account-deletion: doctor first, after locking and checking the staff actor
    SELECT d.doctor_id INTO v_doctor_id
    FROM public.doctor d JOIN public.appointment a ON a.doctor_id = d.doctor_id
    WHERE a.appointment_id = p_appointment_id
    FOR UPDATE OF d;

    SELECT * INTO v_appointment FROM public.appointment$approval$);
        IF revised = body OR revised NOT LIKE '%IF v_appointment.status <> ''pending'' THEN%' THEN
            RAISE EXCEPTION 'Review approval function before upgrading';
        END IF;
        EXECUTE replace(revised, 'IF v_appointment.status <> ''pending'' THEN',
            'IF v_appointment.doctor_id IS DISTINCT FROM v_doctor_id THEN
        RAISE EXCEPTION ''APPOINTMENT_CHANGED_RETRY'';
    END IF;
    IF v_appointment.status <> ''pending'' THEN');
    END IF;
END;
$upgrade$;

-- Require the verified SET NULL relationship. Never silently cascade appointments.
DO $check$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid
        WHERE c.conrelid = 'public.appointment'::regclass
          AND c.confrelid = 'public."user"'::regclass
          AND c.conkey = ARRAY[a.attnum] AND a.attname = 'user_id'
          AND NOT a.attnotnull AND c.confdeltype = 'n' AND c.convalidated
    ) THEN RAISE EXCEPTION 'Check appointment.user_id nullable FK ON DELETE SET NULL'; END IF;

    -- Parent locks only prevent late inserts where these relationships are enforced.
    IF EXISTS (
        SELECT 1 FROM (VALUES
            ('public.doctor'::regclass, 'user_id', 'public."user"'::regclass),
            ('public.reception_doctors', 'user_id', 'public."user"'),
            ('public.notifications', 'user_id', 'public."user"'),
            ('public.user_devices', 'user_id', 'public."user"'),
            ('public.notification_reads', 'notification_id', 'public.notifications'),
            ('public.notification_reads', 'device_id', 'public.user_devices')
        ) AS required(child, col, parent)
        WHERE NOT EXISTS (
            SELECT 1 FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid
            WHERE c.conrelid = required.child AND c.confrelid = required.parent
              AND c.conkey = ARRAY[a.attnum] AND a.attname = required.col
              AND c.contype = 'f' AND c.convalidated
        )
    ) THEN RAISE EXCEPTION 'Review missing account or notification FK before enabling deletion'; END IF;
END;
$check$;

CREATE INDEX IF NOT EXISTS deletion_outbox_user_idx ON public.doctor_booking_notification_outbox(user_id);
CREATE INDEX IF NOT EXISTS deletion_appointment_user_idx ON public.appointment(user_id, appointment_id);
CREATE INDEX IF NOT EXISTS deletion_reads_device_idx ON public.notification_reads(device_id);

-- A fresh installation may have no legacy overload to revoke.
DO $legacy$
BEGIN
    IF to_regprocedure('public.delete_patient_account(integer)') IS NOT NULL THEN
        REVOKE EXECUTE ON FUNCTION public.delete_patient_account(integer)
            FROM PUBLIC, anon, authenticated, service_role;
    END IF;
END;
$legacy$;

CREATE OR REPLACE FUNCTION public.delete_patient_account(
    p_user_id integer, p_expected_credentials text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $delete$
DECLARE
    account public."user"%ROWTYPE;
    cancelled integer;
    detached integer;
BEGIN
    IF p_user_id IS NULL OR p_user_id <= 0 OR p_expected_credentials IS NULL THEN
        RAISE EXCEPTION 'ACCOUNT_INVALID_DATA';
    END IF;
    -- Serialize with booking creation and credential edits. Allow FK KEY SHARE
    -- from an in-flight doctor suspension until all appointments are locked.
    SELECT * INTO account FROM public."user" WHERE user_id = p_user_id FOR NO KEY UPDATE;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
    IF account.role IS DISTINCT FROM 'user' OR account.is_active IS DISTINCT FROM 'active'
       OR account.phone_verified IS NOT TRUE THEN RAISE EXCEPTION 'ACCOUNT_DELETE_FORBIDDEN'; END IF;
    IF encode(sha256(convert_to(account.password || ':' || account.phone_number, 'UTF8')), 'hex')
        IS DISTINCT FROM p_expected_credentials THEN RAISE EXCEPTION 'ACCOUNT_INVALID_DATA'; END IF;

    PERFORM 1 FROM public.appointment WHERE user_id = p_user_id ORDER BY appointment_id FOR UPDATE;
    PERFORM 1 FROM public."user" WHERE user_id = p_user_id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.doctor WHERE user_id = p_user_id)
       OR EXISTS (SELECT 1 FROM public.reception_doctors WHERE user_id = p_user_id)
    THEN RAISE EXCEPTION 'ACCOUNT_DELETE_FORBIDDEN'; END IF;

    UPDATE public.appointment SET status = 'cancelled'
    WHERE user_id = p_user_id AND status = 'pending'
      AND appointment_date >= (clock_timestamp() AT TIME ZONE 'Asia/Aden')::date;
    GET DIAGNOSTICS cancelled = ROW_COUNT;

    PERFORM 1 FROM public.notifications WHERE user_id = p_user_id ORDER BY notification_id FOR UPDATE;
    PERFORM 1 FROM public.user_devices WHERE user_id = p_user_id ORDER BY device_id FOR UPDATE;
    DELETE FROM public.doctor_booking_notification_outbox WHERE user_id = p_user_id;
    DELETE FROM public.notification_reads
    WHERE notification_id IN (SELECT notification_id FROM public.notifications WHERE user_id = p_user_id)
       OR device_id IN (SELECT device_id FROM public.user_devices WHERE user_id = p_user_id);
    DELETE FROM public.notifications WHERE user_id = p_user_id;
    DELETE FROM public.user_devices WHERE user_id = p_user_id;
    UPDATE public.appointment SET user_id = NULL WHERE user_id = p_user_id;
    GET DIAGNOSTICS detached = ROW_COUNT;
    DELETE FROM public."user" WHERE user_id = p_user_id;
    IF NOT FOUND THEN RAISE EXCEPTION 'ACCOUNT_NOT_FOUND'; END IF;
    RETURN jsonb_build_object('success', true, 'cancelled_appointments', cancelled,
        'detached_appointments', detached);
END;
$delete$;

REVOKE ALL ON FUNCTION public.delete_patient_account(integer,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.delete_patient_account(integer,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
