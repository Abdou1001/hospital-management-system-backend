CREATE OR REPLACE FUNCTION public.complete_password_reset(
    p_user_id bigint,
    p_password_hash text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_reset_verified boolean;
    v_reset_expires timestamp without time zone;
BEGIN
    IF p_password_hash IS NULL OR length(trim(p_password_hash)) < 20 THEN
        RAISE EXCEPTION 'PASSWORD_HASH_INVALID';
    END IF;

    SELECT password_reset_verified, password_reset_expires
    INTO v_reset_verified, v_reset_expires
    FROM public."user"
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'USER_NOT_FOUND';
    END IF;

    IF NOT COALESCE(v_reset_verified, false)
        OR v_reset_expires IS NULL
        OR v_reset_expires <= timezone('utc', CURRENT_TIMESTAMP) THEN
        RAISE EXCEPTION 'PASSWORD_RESET_EXPIRED';
    END IF;

    UPDATE public."user"
    SET password = p_password_hash,
        password_changed_at = timezone('utc', CURRENT_TIMESTAMP),
        password_reset_code = NULL,
        password_reset_expires = NULL,
        password_reset_verified = false
    WHERE user_id = p_user_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_phone_change(
    p_user_id bigint,
    p_hashed_otp text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_phone_otp text;
    v_phone_otp_expires timestamp without time zone;
    v_new_phone_number text;
BEGIN
    SELECT phone_otp, phone_otp_expires, new_phone_number
    INTO v_phone_otp, v_phone_otp_expires, v_new_phone_number
    FROM public."user"
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'USER_NOT_FOUND';
    END IF;

    IF p_hashed_otp IS NULL OR p_hashed_otp <> v_phone_otp THEN
        RAISE EXCEPTION 'PHONE_OTP_INVALID';
    END IF;

    IF v_new_phone_number IS NULL
        OR v_phone_otp_expires IS NULL
        OR v_phone_otp_expires <= timezone('utc', CURRENT_TIMESTAMP) THEN
        RAISE EXCEPTION 'PHONE_OTP_INVALID_OR_EXPIRED';
    END IF;

    BEGIN
        UPDATE public."user"
        SET phone_number = v_new_phone_number,
            new_phone_number = NULL,
            phone_otp = NULL,
            phone_otp_expires = NULL,
            phone_otp_sent_at = NULL
        WHERE user_id = p_user_id;
    EXCEPTION WHEN unique_violation THEN
        RAISE EXCEPTION 'PHONE_NUMBER_ALREADY_EXISTS';
    END;
END;
$$;

CREATE OR REPLACE FUNCTION public.approve_appointment_with_lock(
    p_appointment_id bigint,
    p_actor_user_id bigint
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_actor_role text;
    v_actor_status text;
    v_appointment public.appointment%ROWTYPE;
    v_doctor_id bigint;
    v_doctor_status text;
    v_schedule_status text;
BEGIN
    SELECT role, is_active
    INTO v_actor_role, v_actor_status
    FROM public."user"
    WHERE user_id = p_actor_user_id
    FOR UPDATE;

    IF NOT FOUND OR v_actor_status <> 'active' OR v_actor_role NOT IN ('admin', 'reception') THEN
        RAISE EXCEPTION 'APPOINTMENT_ACCESS_DENIED';
    END IF;

    SELECT *
    INTO v_appointment
    FROM public.appointment
    WHERE appointment_id = p_appointment_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'APPOINTMENT_NOT_FOUND';
    END IF;

    IF v_actor_role = 'reception' AND NOT EXISTS (
        SELECT 1
        FROM public.reception_departments
        WHERE user_id = p_actor_user_id
            AND depart_id = v_appointment.depart_id
    ) THEN
        RAISE EXCEPTION 'APPOINTMENT_ACCESS_DENIED';
    END IF;

    IF v_appointment.status <> 'pending' THEN
        RAISE EXCEPTION 'APPOINTMENT_NOT_PENDING';
    END IF;

    SELECT doctor_id, status
    INTO v_doctor_id, v_doctor_status
    FROM public.doctor
    WHERE doctor_id = v_appointment.doctor_id
    FOR UPDATE;

    IF NOT FOUND OR v_doctor_status <> 'active' THEN
        RAISE EXCEPTION 'APPOINTMENT_SCHEDULE_UNAVAILABLE';
    END IF;

    SELECT status
    INTO v_schedule_status
    FROM public.doctor_schedule
    WHERE schedule_id = v_appointment.schedule_id
        AND doctor_id = v_doctor_id
    FOR UPDATE;

    IF NOT FOUND OR v_schedule_status <> 'active' THEN
        RAISE EXCEPTION 'APPOINTMENT_SCHEDULE_UNAVAILABLE';
    END IF;

    UPDATE public.appointment
    SET status = 'approved'
    WHERE appointment_id = p_appointment_id
        AND status = 'pending';

    IF NOT FOUND THEN
        RAISE EXCEPTION 'APPOINTMENT_CHANGED_RETRY';
    END IF;

    RETURN p_appointment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.complete_password_reset(bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_phone_change(bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.approve_appointment_with_lock(bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.complete_password_reset(bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.verify_phone_change(bigint, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.approve_appointment_with_lock(bigint, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.get_dashboard_revenue_totals()
RETURNS TABLE (
    total_revenue numeric,
    monthly_revenue numeric
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
    SELECT
        COALESCE(SUM(appointment.total_amount), 0) AS total_revenue,
        COALESCE(
            SUM(appointment.total_amount) FILTER (
                WHERE appointment.created_at >= date_trunc(
                    'month',
                    CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Aden'
                )
            ),
            0
        ) AS monthly_revenue
    FROM public.appointment AS appointment
    WHERE appointment.status = 'approved';
$$;

REVOKE ALL ON FUNCTION public.get_dashboard_revenue_totals() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_dashboard_revenue_totals() TO service_role;
