-- Generates per-(schedule_id, appointment_date) booking numbers atomically
-- inside the existing appointment creation transaction using booking_settings.

CREATE OR REPLACE FUNCTION public.create_appointment_with_booking_lock(
    p_appointment jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
    v_user_status text;
    v_doctor_id bigint;
    v_requested_doctor_id bigint;
    v_doctor_status text;
    v_doctor_hidden boolean;
    v_is_booking_open boolean;
    v_booking_reopen_at timestamptz;
    v_schedule_status text;
    v_schedule_day text;
    v_schedule_max_patients integer;
    v_doctor_fee numeric;
    v_discount_amount numeric;
    v_appointment_date date;
    v_today date := (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Aden')::date;
    v_expected_day text;
    v_booking_number_start integer;
    v_booking_number integer;
    v_appointment jsonb;
BEGIN
    -- 1. Lock the patient account and verify it is active.
    SELECT u.is_active
    INTO v_user_status
    FROM public."user" AS u
    WHERE u.user_id = (p_appointment ->> 'user_id')::bigint
    FOR UPDATE;

    IF NOT FOUND OR v_user_status <> 'active' THEN
        RAISE EXCEPTION 'APPOINTMENT_USER_UNAVAILABLE';
    END IF;

    -- 2. Lock the doctor row resolved from the selected schedule.
    SELECT doctor.doctor_id, doctor.status, doctor.is_hidden,
        doctor.is_booking_open, doctor.booking_reopen_at
    INTO v_doctor_id, v_doctor_status, v_doctor_hidden,
        v_is_booking_open, v_booking_reopen_at
    FROM public.doctor_schedule AS schedule
    JOIN public.doctor AS doctor ON doctor.doctor_id = schedule.doctor_id
    WHERE schedule.schedule_id = (p_appointment ->> 'schedule_id')::bigint
    FOR UPDATE OF doctor;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'APPOINTMENT_SCHEDULE_NOT_FOUND';
    END IF;

    IF NULLIF(p_appointment ->> 'doctor_id', '') IS NOT NULL THEN
        v_requested_doctor_id := (p_appointment ->> 'doctor_id')::bigint;
        IF v_requested_doctor_id <> v_doctor_id THEN
            RAISE EXCEPTION 'APPOINTMENT_DOCTOR_MISMATCH';
        END IF;
    END IF;

    -- 3. Lock the schedule row so concurrent bookings for the same schedule_id
    -- are serialized before checking capacity and computing booking_number.
    SELECT schedule.status, schedule.day_of_week, schedule.max_patients
    INTO v_schedule_status, v_schedule_day, v_schedule_max_patients
    FROM public.doctor_schedule AS schedule
    WHERE schedule.schedule_id = (p_appointment ->> 'schedule_id')::bigint
        AND schedule.doctor_id = v_doctor_id
    FOR UPDATE;

    IF NOT FOUND OR v_schedule_status <> 'active' THEN
        RAISE EXCEPTION 'APPOINTMENT_SCHEDULE_UNAVAILABLE';
    END IF;

    IF v_doctor_hidden OR v_doctor_status <> 'active' THEN
        RAISE EXCEPTION 'APPOINTMENT_DOCTOR_UNAVAILABLE';
    END IF;

    v_appointment_date := (p_appointment ->> 'appointment_date')::date;

    IF v_appointment_date < v_today OR v_appointment_date > v_today + 7 THEN
        RAISE EXCEPTION 'APPOINTMENT_DATE_INVALID';
    END IF;

    v_expected_day := CASE EXTRACT(DOW FROM v_appointment_date)::integer
        WHEN 0 THEN 'الاحد'
        WHEN 1 THEN 'الاثنين'
        WHEN 2 THEN 'الثلاثاء'
        WHEN 3 THEN 'الاربعاء'
        WHEN 4 THEN 'الخميس'
        WHEN 5 THEN 'الجمعة'
        WHEN 6 THEN 'السبت'
    END;

    IF replace(replace(trim(v_schedule_day), 'أ', 'ا'), 'إ', 'ا') <> v_expected_day THEN
        RAISE EXCEPTION 'APPOINTMENT_SCHEDULE_DAY_INVALID';
    END IF;

    IF NOT COALESCE(v_is_booking_open, true)
        AND v_booking_reopen_at IS NOT NULL
        AND v_booking_reopen_at <= CURRENT_TIMESTAMP THEN
        UPDATE public.doctor
        SET is_booking_open = true, booking_reopen_at = NULL
        WHERE doctor_id = v_doctor_id;
        v_is_booking_open := true;
    END IF;

    IF NOT COALESCE(v_is_booking_open, true) THEN
        RAISE EXCEPTION 'DOCTOR_BOOKING_CLOSED';
    END IF;

    -- 4. Prevent duplicate active/pending bookings for the same patient details.
    IF EXISTS (
        SELECT 1
        FROM public.appointment AS appointment
        WHERE appointment.schedule_id = (p_appointment ->> 'schedule_id')::bigint
            AND appointment.appointment_date = v_appointment_date
            AND appointment.patient_phone = p_appointment ->> 'patient_phone'
            AND appointment.patient_name = p_appointment ->> 'patient_name'
            AND appointment.status IN ('pending', 'approved')
    ) THEN
        RAISE EXCEPTION 'APPOINTMENT_DUPLICATE';
    END IF;

    -- 5. Enforce schedule capacity using only pending and approved appointments.
    IF (
        SELECT count(*)
        FROM public.appointment AS appointment
        WHERE appointment.schedule_id = (p_appointment ->> 'schedule_id')::bigint
            AND appointment.appointment_date = v_appointment_date
            AND appointment.status IN ('pending', 'approved')
    ) >= v_schedule_max_patients THEN
        RAISE EXCEPTION 'APPOINTMENT_CAPACITY_REACHED';
    END IF;

    -- 6. Validate doctor fee and discount snapshot values.
    SELECT doctor.consultation_fee, COALESCE(doctor.discount_amount, 0)
    INTO v_doctor_fee, v_discount_amount
    FROM public.doctor AS doctor
    WHERE doctor.doctor_id = v_doctor_id;

    IF v_doctor_fee IS NULL
        OR v_doctor_fee < 0
        OR v_discount_amount < 0
        OR v_discount_amount > v_doctor_fee THEN
        RAISE EXCEPTION 'DOCTOR_DISCOUNT_INVALID';
    END IF;

    -- 7. Read the global starting booking number and advance monotonically per
    -- (schedule_id, appointment_date), including cancelled/rejected records.
    SELECT bs.booking_number_start
    INTO v_booking_number_start
    FROM public.booking_settings AS bs
    WHERE bs.id = 1
    FOR SHARE;

    IF NOT FOUND OR v_booking_number_start IS NULL THEN
        RAISE EXCEPTION 'BOOKING_SETTINGS_NOT_FOUND';
    END IF;

    SELECT GREATEST(
        COALESCE(MAX(appointment.booking_number), v_booking_number_start - 1),
        v_booking_number_start - 1
    ) + 1
    INTO v_booking_number
    FROM public.appointment AS appointment
    WHERE appointment.schedule_id = (p_appointment ->> 'schedule_id')::bigint
        AND appointment.appointment_date = v_appointment_date
        AND appointment.booking_number IS NOT NULL;

    INSERT INTO public.appointment AS appointment (
        user_id, schedule_id, doctor_id, patient_name, patient_phone,
        patient_age, patient_gender, notes, payment_receipt, appointment_date,
        doctor_fee, discount_amount, total_amount, booking_number, status, admin_notes, created_at
    )
    VALUES (
        (p_appointment ->> 'user_id')::bigint,
        (p_appointment ->> 'schedule_id')::bigint,
        v_doctor_id,
        p_appointment ->> 'patient_name',
        p_appointment ->> 'patient_phone',
        (p_appointment ->> 'patient_age')::integer,
        p_appointment ->> 'patient_gender',
        p_appointment ->> 'notes',
        p_appointment ->> 'payment_receipt',
        v_appointment_date,
        v_doctor_fee,
        v_discount_amount,
        v_doctor_fee - v_discount_amount,
        v_booking_number,
        'pending',
        NULL,
        CURRENT_TIMESTAMP
    )
    RETURNING to_jsonb(appointment) INTO v_appointment;

    RETURN v_appointment;
END;
$$;

REVOKE ALL ON FUNCTION public.create_appointment_with_booking_lock(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.create_appointment_with_booking_lock(jsonb) TO service_role;
