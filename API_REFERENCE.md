# مرجع API — Hospital Management Backend

## قواعد عامة

- Base URL المحلي: `http://localhost:5175`. كل HTTP API تحت `/api` عدا `GET /health` و`GET /ready`. لا يوجد production URL موثق.
- المصادقة Cookie JWT باسم `token` فقط؛ أرسل `credentials: "include"`. لا يوجد Bearer support. JSON افتراضيًا؛ لا تضبط `Content-Type` يدويًا مع FormData.
- جميع `/api` عليها rate limit عام؛ login/register/OTP لها حدود إضافية. JSON limit 100KB، upload 5MB.
- التواريخ `YYYY-MM-DD`، pending screen يستعمل Asia/Aden. `page=1`, `limit=20`, والحد الأقصى `limit=100`.
- list: `{status,message,pagination,results}`؛ item: `{status,message,results}`؛ Zod: `{status:"fail",errors:[{field,message}]}`.

## جدول المسارات الكامل

|Method|Endpoint|الوصف|Auth / roles|Type|
|---|---|---|---|---|
|GET|`/health`, `/ready`|liveness/readiness|Public|none|
|POST|`/api/auth/login`, `/adminlogin`, `/register`|جلسة/تسجيل|Public|JSON|
|POST|`/api/auth/verify-phone`, `/resend-otp`, `/forget-password`, `/verify-reset-code`, `/reset-password`|OTP/reset|Public|JSON|
|POST|`/api/auth/logout`؛ GET `/api/auth/me`|جلسة حالية|Public / Private|none|
|POST|`/api/auth/change-phone`, `/verify-change-phone`, `/resend-change-phone-otp`|رقم الهاتف|Private|JSON|
|GET/PUT/PATCH|`/api/users/*`|profiles/admin users|Private؛ admin حيث موضح أدناه|JSON|
|GET/POST/PUT/DELETE/PATCH|`/api/doctors/*`, `/api/doctor-schedule/*`, `/api/doctor-departments/*`|أطباء/schedules/relations|Public reads؛ admin writes؛ doctor `/me`|JSON أو FormData|
|GET/POST/PUT/DELETE|`/api/departments/*`, `/api/hospital/*`, `/api/Ads/*`, `/api/bank-accounts/*`|catalog/admin|Public reads؛ admin writes|JSON أو FormData|
|GET/POST/PUT/PATCH|`/api/appointments/*`|حجوزات|Private؛ admin/reception حيث موضح|JSON أو FormData|
|GET/PATCH/DELETE|`/api/notifications/*`; POST/DELETE `/api/devices`|notifications/devices|Optional auth|JSON + `X-Device-Id` للإشعارات|
|GET|`/api/dashboard/statistics`, `/appointments-chart`|Dashboard|Admin|none|

## المصادقة

`POST /api/auth/login` و`/adminlogin`: `{login,password}`، كلاهما string، password ≥6؛ admin login يطلب role `admin`. نجاح: `{status,message,user}` وcookie.  
`POST /api/auth/register`: `full_name` (≥3), `email` optional email/empty, `password`/`confirmPassword` (≥6 ومتطابقان), `phone_number` محلي `7` + 8 أرقام، `gender` (`ذكر|أنثى`)، `date_of_birth` (≥18).  
`POST /api/auth/verify-phone`: `{phone_number,otp}`؛ `POST /resend-otp`: `{phone_number}`.  
`POST /forget-password`: `{phone_number}`؛ `/verify-reset-code`: `{phone_number,resetCode}`؛ `/reset-password`: `{phone_number,newPassword,confirmPassword}`.  
`POST /change-phone`: Private `{phone_number}`؛ `/verify-change-phone`: Private `{otp}`؛ `/resend-change-phone-otp`: Private body فارغ. OTP/reset failures غالبًا 400، session invalid 401، duplicate phone 409. `/logout` يعيد success بلا body، `/me` يعيد current user.

## Users

كل المسارات التالية JSON وPrivate. `GET /api/users` admin: filters `keyword,role,gender,is_active,sort,page,limit`; sort المسموح `created_at,full_name,email,role,phone_number` مع `-` للعكسي. `GET /:id`, `PUT /:id`, `PATCH /:id/status`, `PATCH /:id/role`, `GET/PUT /:id/reception-doctors` كلها admin. update profile fields: `full_name`, `date_of_birth`, `gender`, `email`; role `{role:"admin|reception|user"}` (doctor محمي). تعيين صلاحيات الاستقبال: `{doctor_ids:number[],can_access_all_appointments:boolean}`، ومع الوصول الشامل استخدم `{doctor_ids:[],can_access_all_appointments:true}`. `GET` يعيد نفس الشكل. `PUT /:id/reception-role` يعيّن الدور والصلاحيات ذرّيًا. أخطاء التعيين: `400` للطبيب غير الصالح/المكرر أو لمستخدم ليس reception، `403` لدور doctor المحمي، و`404` للمستخدم غير الموجود.
`GET /profile`, `PUT /profile`, `PATCH /change-password` لأي مستخدم مسجل؛ password body `{current_password,new_password,confirm_password}`.

مثال تعيين أطباء محددين (Admin فقط):
```json
PUT /api/users/14/reception-doctors
{"doctor_ids":[1,2,3],"can_access_all_appointments":false}
```
النتيجة: `{"status":"success","results":{"doctor_ids":[1,2,3],"can_access_all_appointments":false}}`.

مثال الوصول الشامل: `PUT /api/users/14/reception-doctors` مع `{"doctor_ids":[],"can_access_all_appointments":true}`. على Next.js وReact Native استبدلوا حقل `depart_ids` بـ`doctor_ids` والمسار `reception-departments` بـ`reception-doctors`، واعرضوا مفتاح الوصول الشامل منفصلًا؛ لا تفترض الواجهة أن القسم يمنح صلاحية حجز.

## Doctors، schedules، departments

- `GET /api/doctors`: public filters `keyword,status,gender,min_experience,max_experience,min_fee,max_fee,sort,page,limit`; sort `full_name,created_at,consultation_fee,years_exper`. `GET /:id` public.
- Doctor-only: `GET /me`, `/me/appointments` (appointment filters/pagination)، `/me/schedules`، `PATCH /me/booking` body optional `{booking_reopen_date:"YYYY-MM-DD"}`.
- Admin: `POST /api/doctors`, `PUT /:id` multipart optional image field `path_image`; `PATCH /:id/status`, `PATCH /:id/is_hidden` بلا schema/body. Doctor create/update validation تشمل professional fields و`consultation_fee`, `discount_amount`; create يتطلب account password/date of birth. لا ترسل حقول linked-account المحمية عند update.
- `GET /api/doctor-schedule`, `GET /:id` public؛ admin POST/PUT/DELETE و`PATCH /status/:id`. body: `doctor_id`, Arabic `day_of_week`, `shift_type` (`صباحية|مسائية`)، times، `max_patients` 1..100، `status`, optional `notes`.
- `/api/doctor-departments`: GET public؛ GET `/department/:id` و`/doctor/:id` public؛ GET `/:id` admin؛ POST/PUT/DELETE admin body `{doctor_id,depart_id}`.
- `/api/departments`: GET list/detail public; admin POST/PUT multipart `path_image` + `{depart_name}`; DELETE admin.

## Hospital، Ads، Bank accounts

`GET /api/hospital` public; admin `PUT /api/hospital` multipart `path_image` وحقول `hospital_name?`, `location`, `phone_number` (لاحظ أن schema يجعل location/phone required).  
`GET /api/Ads` و`GET /:id` public؛ admin POST/PUT multipart `path_image` و`start_date,end_date`، update optional `status`; DELETE و`PATCH /:id/status` admin. **المسار بحرف A كبير فعليًا**.  
`GET /api/bank-accounts` public؛ بقية CRUD/status admin وmultipart `path_image`. لا توجد Zod validation صريحة لهذا المورد؛ تحقق من service قبل integration.

## Appointments

- `POST /api/appointments`: Private، rate limited، multipart optional `payment_receipt`. body: `schedule_id`, `patient_name` 3..100، `patient_phone` 6..15 digits، `patient_age` 1..120، `patient_gender`، optional `notes` ≤500، `appointment_date`، و`doctor_id` اختياري للتحقق فقط. لا ترسل `depart_id` أو `platform_fee`. ينشئ pending فقط؛ الطبيب يُستخرج من `schedule_id` داخل معاملة الحجز، وأي `doctor_id` مرسل يجب أن يطابقه. نافذة اليوم إلى اليوم السابع، والسعة تعد `pending` و`approved`. السعر response snapshot: `doctor_fee`, `discount_amount`, `total_amount=doctor_fee-discount_amount`.
- `GET /api/appointments`, `/pending`, `/:id`, `PATCH /:id/status`: admin أو reception؛ reception مع `can_access_all_appointments=true` يرى الجميع، وإلا يرى فقط حجوزات `doctor_ids` المعيّنة (القائمة الفارغة لا ترى أي حجز). list filters `keyword,status,day_of_week,appointment_date,from_date,to_date,patient_gender,sort,page,limit` — لا يوجد فلتر قسم للحجوزات. pending اليوم/غد فقط. status body `{status:"pending|approved|rejected|cancelled",admin_notes?}`. أي محاولة للوصول أو المراجعة لطبيب غير معيّن ترجع `403`، بما فيها إرسال `appointment_id` مباشرة.
- `GET /my-appointments`, `PUT /:id`, `PATCH /:id/cancel`: Private ownership server-derived. update uses same patient-editable schema وreceipt optional؛ لا يمكن تعديل reviewed/cancelled حسب service.

## Notifications، devices، dashboard

Notifications تستخدم optional cookie وheader `X-Device-Id`. `GET /api/notifications` يدعم pagination؛ `GET /:id`; `PATCH /read-all`, `PATCH /:id/read`, `DELETE /`, `DELETE /:id`. الزائر يرى الإشعارات العامة فقط ويتعامل معها على جهازه فقط. المستخدم المصادق عليه يرى الإشعارات العامة وإشعاراته الخاصة التي أُنشئت عند أو بعد `user.created_at`؛ ويطبق الـBackend النطاق نفسه على العدّ والقراءة والحذف.
`POST /api/devices`, `DELETE /api/devices`: optional auth، JSON `{expo_push_token,platform}`؛ token مملوك لحساب آخر يرفض.  
Dashboard admin: `GET /api/dashboard/statistics`; `GET /appointments-chart?year=YYYY&month=1..12`، وحقل `month` اختياري لتصفية الرسم البياني لشهر محدد.

## FormData وfetch

JSON:
```js
await fetch('/api/auth/login',{method:'POST',credentials:'include',headers:{'Content-Type':'application/json'},body:JSON.stringify({login:'777654321',password:'secret'})});
```
FormData (doctor/department/ad/bank/hospital/appointment file routes فقط):
```js
const form=new FormData(); form.append('patient_name','مثال'); form.append('schedule_id','1'); form.append('payment_receipt',file);
await fetch('/api/appointments',{method:'POST',credentials:'include',body:form});
```

## Known Integration Risks and Documentation Gaps

|المسار/الملف|الملاحظة|الأثر|
|---|---|---|
|`/api/Ads`|capital `A` في mount|استعمل المسار كما هو، لا تفترض lowercase.|
|bank accounts|لا يوجد Zod schema route|الحقول الدقيقة تحتاج مراجعة service أو تجربة staging.|
|notifications/devices|لا يوجد Zod route validation|تحقق client-side، وتعامل مع 400/403 من service.|
|SQL migrations|ليست تنفيذًا حيًا تلقائيًا|نفذ migration المطلوبة قبل reset/phone/approval الجديدة.|
|mobile clients|cookie auth فقط|React Native يحتاج cookie jar/network configuration؛ لا يوجد bearer API موثق.|
