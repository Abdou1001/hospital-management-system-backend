-- Operator-only metadata review. No application data or secret values.
-- Also run patient_account_review.sql and compare live bodies with the release.
SELECT c.oid::regclass AS relation, c.relrowsecurity, c.relforcerowsecurity,
       has_table_privilege('anon', c.oid, 'SELECT') AS anon_read,
       has_table_privilege('authenticated', c.oid, 'SELECT') AS signed_in_read
FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
WHERE n.nspname IN ('public','storage') AND c.relkind IN ('r','p','v')
ORDER BY 1;

SELECT schemaname, tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies WHERE schemaname IN ('public','storage') ORDER BY 1,2,3;

SELECT id, public, file_size_limit, allowed_mime_types
FROM storage.buckets WHERE id IN ('payment-receipts','doctor-images','department-images',
'Hospital-image','ad-images','bank-accounts-images');

SELECT p.oid::regprocedure AS signature, p.prosecdef AS definer,
       pg_get_userbyid(p.proowner) AS owner,
       (SELECT setting FROM unnest(p.proconfig) AS setting WHERE setting LIKE 'search_path=%' LIMIT 1) AS path,
       has_function_privilege('anon',p.oid,'EXECUTE') AS anon_exec,
       has_function_privilege('authenticated',p.oid,'EXECUTE') AS authenticated_exec,
       has_function_privilege('service_role',p.oid,'EXECUTE') AS service_exec
FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
WHERE n.nspname='public' AND p.prokind='f' ORDER BY 1;

SELECT c.conrelid::regclass AS child_table, c.conname, pg_get_constraintdef(c.oid) AS definition,
       c.convalidated, c.confdeltype, a.attnotnull, c.conkey=ARRAY[a.attnum] AS exact_column
FROM pg_constraint c JOIN pg_attribute a ON a.attrelid=c.conrelid AND a.attname='user_id'
WHERE c.contype='f' AND c.confrelid='public."user"'::regclass ORDER BY 1,2;

SELECT trigger_schema, event_object_table, trigger_name, event_manipulation, action_statement
FROM information_schema.triggers WHERE trigger_schema='public'
AND event_object_table IN ('user','appointment','notifications','user_devices','doctor_booking_notification_outbox');

SELECT table_name, column_name, data_type, character_maximum_length, is_nullable
FROM information_schema.columns WHERE table_schema='public' AND table_name='user'
AND column_name IN ('password_reset_code','password_reset_expires','phone_otp','phone_verified','role');
