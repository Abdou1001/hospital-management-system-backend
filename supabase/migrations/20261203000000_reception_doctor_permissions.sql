-- Reception access is scoped by doctor rather than department.
-- Apply this migration in Supabase after the reception_doctors table and
-- replace_reception_doctors(integer, integer[], boolean) RPC are available.

CREATE OR REPLACE FUNCTION public.change_user_role_and_clear_reception_doctors(
    p_user_id integer,
    p_role text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    target_role text;
BEGIN
    SELECT role INTO target_role
    FROM public."user"
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
    IF target_role = 'doctor' OR p_role = 'doctor' THEN
        RAISE EXCEPTION 'DOCTOR_ROLE_PROTECTED';
    END IF;
    IF p_role NOT IN ('admin', 'reception', 'user') THEN
        RAISE EXCEPTION 'INVALID_ROLE';
    END IF;

    UPDATE public."user"
    SET role = p_role,
        can_access_all_appointments = CASE WHEN p_role = 'reception'
            THEN can_access_all_appointments ELSE false END
    WHERE user_id = p_user_id;

    IF p_role <> 'reception' THEN
        DELETE FROM public.reception_doctors WHERE user_id = p_user_id;
    END IF;
END;
$$;

CREATE OR REPLACE FUNCTION public.assign_reception_role_with_doctors(
    p_user_id integer,
    p_doctor_ids integer[],
    p_can_access_all_appointments boolean
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    target_role text;
    requested_doctor_ids integer[] := COALESCE(p_doctor_ids, ARRAY[]::integer[]);
BEGIN
    SELECT role INTO target_role
    FROM public."user"
    WHERE user_id = p_user_id
    FOR UPDATE;

    IF NOT FOUND THEN RAISE EXCEPTION 'USER_NOT_FOUND'; END IF;
    IF target_role = 'doctor' THEN RAISE EXCEPTION 'DOCTOR_ROLE_PROTECTED'; END IF;

    UPDATE public."user" SET role = 'reception' WHERE user_id = p_user_id;
    PERFORM public.replace_reception_doctors(
        p_user_id,
        requested_doctor_ids,
        COALESCE(p_can_access_all_appointments, false)
    );
END;
$$;

-- Locks the actor and appointment so a permission change cannot race a rejection,
-- cancellation, or reset to pending. Approval remains handled by its existing lock RPC.
CREATE OR REPLACE FUNCTION public.change_appointment_status_with_reception_access(
    p_appointment_id integer,
    p_actor_user_id integer,
    p_status text,
    p_admin_notes text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    actor_role text;
    actor_status text;
    actor_all_access boolean;
    appointment_row public.appointment%ROWTYPE;
BEGIN
    SELECT role, is_active, can_access_all_appointments
    INTO actor_role, actor_status, actor_all_access
    FROM public."user"
    WHERE user_id = p_actor_user_id
    FOR UPDATE;

    IF NOT FOUND OR actor_status <> 'active' OR actor_role NOT IN ('admin', 'reception') THEN
        RAISE EXCEPTION 'APPOINTMENT_ACCESS_DENIED';
    END IF;

    SELECT * INTO appointment_row
    FROM public.appointment
    WHERE appointment_id = p_appointment_id
    FOR UPDATE;

    IF NOT FOUND THEN RAISE EXCEPTION 'APPOINTMENT_NOT_FOUND'; END IF;
    IF appointment_row.status = 'cancelled' THEN RAISE EXCEPTION 'APPOINTMENT_CANCELLED'; END IF;

    IF actor_role = 'reception' AND NOT COALESCE(actor_all_access, false) AND NOT EXISTS (
        SELECT 1 FROM public.reception_doctors
        WHERE user_id = p_actor_user_id AND doctor_id = appointment_row.doctor_id
    ) THEN RAISE EXCEPTION 'APPOINTMENT_ACCESS_DENIED'; END IF;

    UPDATE public.appointment
    SET status = p_status, admin_notes = p_admin_notes
    WHERE appointment_id = p_appointment_id;
END;
$$;

REVOKE ALL ON FUNCTION public.change_user_role_and_clear_reception_doctors(integer, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.assign_reception_role_with_doctors(integer, integer[], boolean) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.change_appointment_status_with_reception_access(integer, integer, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.change_user_role_and_clear_reception_doctors(integer, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.assign_reception_role_with_doctors(integer, integer[], boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.change_appointment_status_with_reception_access(integer, integer, text, text) TO service_role;
