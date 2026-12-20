-- Read-only metadata checks for the operator, before and after the upgrade.
-- No patient rows or secrets are required.
SELECT p.oid::regprocedure AS signature,
       pg_get_functiondef(p.oid) AS definition,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_exec,
       has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_exec
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public' AND p.proname IN (
    'delete_patient_account', 'create_appointment_with_booking_lock',
    'toggle_doctor_booking', 'approve_appointment_with_lock',
    'change_appointment_status_with_reception_access', 'get_appointments_by_month',
    'get_dashboard_revenue_totals'
) ORDER BY 1;

SELECT conrelid::regclass AS child_table, conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE contype = 'f' AND confrelid IN (
    'public."user"'::regclass, 'public.notifications'::regclass,
    'public.user_devices'::regclass, 'public.appointment'::regclass
) ORDER BY 1, 2;

SELECT table_name, column_name, is_nullable, is_identity, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name IN ('appointment','user','user_devices')
    AND column_name IN ('user_id','device_id','phone_number','email');

SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = 'public'
AND tablename IN ('user','appointment','doctor','reception_doctors','notifications',
    'notification_reads','user_devices','doctor_booking_notification_outbox')
ORDER BY tablename;
