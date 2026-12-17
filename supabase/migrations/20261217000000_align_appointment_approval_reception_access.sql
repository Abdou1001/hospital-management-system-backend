-- Keep the approval lock RPC aligned with the current doctor-scoped
-- Reception permissions and the appointment.doctor_id schema.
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
    v_actor_can_access_all boolean;
    v_appointment public.appointment%ROWTYPE;
    v_doctor_id bigint;
    v_doctor_status text;
    v_schedule_status text;
BEGIN
    SELECT role, is_active, can_access_all_appointments
    INTO v_actor_role, v_actor_status, v_actor_can_access_all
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

    IF v_actor_role = 'reception'
        AND NOT COALESCE(v_actor_can_access_all, false)
        AND NOT EXISTS (
            SELECT 1
            FROM public.reception_doctors
            WHERE user_id = p_actor_user_id
                AND doctor_id = v_appointment.doctor_id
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

REVOKE ALL ON FUNCTION public.approve_appointment_with_lock(bigint, bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.approve_appointment_with_lock(bigint, bigint) TO service_role;
