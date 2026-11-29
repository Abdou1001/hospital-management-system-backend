# تدقيق جاهزية الإنتاج — Hospital Management System Backend

تاريخ التدقيق: 28 نوفمبر 2026  
النطاق: مراجعة ساكنة للمستودع واختبارات محلية فقط. لم تُعدّل شيفرة التطبيق أو قاعدة البيانات أو الإعدادات أو التبعيات أثناء هذا التدقيق.

## الحكم التنفيذي

**قرار الإطلاق: غير جاهز للإطلاق التجاري قبل معالجة عناصر P0 وP1.**

المنظومة لديها نقاط قوة حقيقية: المصادقة مشتقة من سياق الخادم، أذونات الاستقبال تُقيّد الاستعلام قبل التقسيم إلى صفحات، وحجز الموعد الجديد محمي في SQL بأقفال صفوف، كما أن إشعارات إلغاء حجوزات الطبيب تستخدم outbox دائمًا مع lease. لكن توجد ثغرات مباشرة في دورة OTP وإعادة كلمة المرور، وإمكانية لتجاوز سعة الموعد عند قبول حجوزات متزامنة، ومخاطر تشغيل/شبكة تمنع اعتمادها للإنتاج كما هي.

## حدود الدليل وما لم يُتحقق منه

- تم فحص مصدر Node.js وDocker Compose وملفات SQL الموجودة في `supabase/migrations`.
- **غير متحقق من البيئة الحية:** تطبيق migrations في Supabase، سياسات RLS وStorage، الفهارس والخطط (`EXPLAIN ANALYZE`)، أسرار البيئة، النسخ الاحتياطي والاستعادة، جدار VPS الناري، TLS/reverse proxy، مراقبة الإنتاج، وحجم البيانات الفعلي.
- لذلك، كل عبارة عن `Redis` المنشور أو `trust proxy` هي حقيقة من الإعدادات المصدرية؛ قابلية الاستغلال من الإنترنت مشروطة بكون منفذ الحاوية مكشوفًا من VPS، وهو ما لا يمكن إثباته من المستودع.

## بطاقة النضج

| المحور | الدرجة | الملاحظة |
| --- | ---: | --- |
| الأمان | 3/10 | تسريب OTP في السجل، reset صالح بعد انتهاء المدة، cookie غير `secure`، وتعطيل الحساب لا يُفرض في كل طلب. |
| صحة البيانات والتزامن | 5/10 | إنشاء الحجز محمي بقفل؛ اعتماد الحجز نفسه ليس ذريًا. |
| الأداء وقابلية 10k مستخدم | 4/10 | كاش وعمليات متوازية موجودة، لكن dashboard غير محدود، pagination غير مسقوف، و`KEYS` على Redis. |
| الاعتمادية والتشغيل | 4/10 | outbox جيد، لكن لا مهلات لمزودي الإرسال، jobs داخل كل instance، ولا إغلاق graceful أو observability مناسب. |
| الاختبارات والجودة | 6/10 | 39 اختبارًا موجهًا تمر، إلا أن أمر الاختبار الرسمي يفشل بسبب التقاط load test. |
| **الإجمالي** | **4/10** | مناسب لبيئة تطوير/تجريب بعد إصلاحات محدودة؛ غير مناسب للإطلاق التجاري الحالي. |

## عناصر P0 — أوقف الإطلاق

### P0-1: رموز OTP الحساسة تُطبع في سجلات التطبيق

- **الدليل:** `src/services/auth/password.service.js:78` يطبع رمز إعادة كلمة المرور، و`src/services/auth/phone.service.js:58` يطبع رمز تغيير الهاتف.  
- **الأثر:** كل من يقرأ سجلات الحاوية أو مزود السجلات قد يعيد ضبط كلمة مرور مستخدم أو يستغل تدفق تغيير الرقم. هذا يكسر سرية العامل الثاني حتى لو كانت الأكواد مخزنة hashed في قاعدة البيانات.
- **الإصلاح:** إزالة طباعة الرمز نهائيًا، وإجراء بحث يمنع تسجيل OTP/token/password/Authorization header. سجّل فقط request ID ونوع العملية والنتيجة.
- **التحقق بعد الإصلاح:** اختبار يلتقط logger ويتأكد أن OTP لا يظهر مطلقًا؛ مراجعة retention وصلاحيات الوصول إلى logs.

## عناصر P1 — قبل الإطلاق

### P1-1: إعادة ضبط كلمة المرور تبقى صالحة بعد انتهاء الرمز

- **الدليل:** `verifyPasswordResetCode` يتحقق من `password_reset_expires` في `src/services/auth/password.service.js:96-119` ثم يجعل `password_reset_verified=true`. `resetPassword` في `:135-168` يتحقق من ذلك العلم فقط ولا يعيد فحص الصلاحية أو الرمز.
- **الأثر:** من تحقق من OTP قبل انتهائه يستطيع تغيير كلمة المرور لاحقًا دون حد زمني حتى يُنشأ طلب جديد أو يُستهلك العلم.
- **الإصلاح:** اجعل عملية التحقق/إعادة الضبط ذرية في RPC أو حدّث بشرط `password_reset_verified = true AND password_reset_expires > now()`، ثم امسح الحالة في نفس العملية. أضف اختبارًا لانتهاء المدة بين verify وreset.

### P1-2: انتهاء OTP لتفعيل الهاتف غير موثوق

- **الدليل:** `src/services/auth/otp.service.js:47-53` يحوّل تاريخ Supabase إلى `expiresAt` لكنه يقارن لاحقًا `Date.now() > user.phone_otp_expires`. قيمة timestamp القادمة من PostgREST عادة string؛ المقارنة العددية مع ISO string تتحول إلى `NaN`.
- **الأثر:** قد يقبل رمز تفعيل منتهيًا بدل رفضه.
- **الإصلاح:** قارن `Date.now() > expiresAt` بعد التحقق من أن `expiresAt` رقم صالح، واحذف سجلات الوقت التشخيصية في `:49-50`. أضف اختبار timestamp بصيغة ISO منتهٍ.

### P1-3: حالة تعطيل الحساب لا تُفرض بشكل موحد

- **الدليل:** `protect` و`optionalProtect` في `src/middlewares/auth.middleware.js:11-106` يجلبان المستخدم ثم لا يفحصان حالة النشاط. كما أن التسجيل يكتب `is_active` في `src/services/auth/register.service.js:92` بينما تسجيل الدخول يقرأ `is_Active` في `src/services/auth/login.service.js:49,103`.
- **الأثر:** المستخدم المعطل قد يحتفظ بالوصول حتى انتهاء JWT، وقد لا يُرفض دخوله أصلًا إذا كان اسم العمود الفعلي lowercase كما يوحي التسجيل.
- **الإصلاح:** توحيد اسم العمود وفق schema الحي، وفحص الحالة في middleware لكل طلب محمي وفي login. عند التعطيل، أبطل الجلسات/زد `token_version` أو استخدم cutoff موحدًا. تحقق بمستخدم معطل قبل وبعد login.

### P1-4: cookie المصادقة لا يفرض HTTPS

- **الدليل:** `src/services/auth/auth.helpers.js:33-37` يضع `secure: false` دائمًا.
- **الأثر:** إذا وصل أي مسار HTTP إلى التطبيق أو reverse proxy على نحو غير صحيح، يمكن إرسال JWT cookie دون TLS.
- **الإصلاح:** اجعل `secure` صحيحًا في الإنتاج، فعّل HTTPS/HSTS في reverse proxy، واضبط `trust proxy` ليطابق proxy المعروف فقط. اختبر login من origin الإنتاج.

### P1-5: قبول حجزين متزامنين يمكن أن يتجاوز سعة schedule

- **الدليل:** `src/services/appointments/status.service.js:33-61` ينفذ count للحجوزات approved ثم update للحجز في عملية منفصلة بلا قفل أو شرط ذري. بالمقابل SQL الخاص بإنشاء الحجز يقفل doctor/schedule في `supabase/migrations/20261127000001_harden_doctor_booking_rpcs.sql:151-273`.
- **الأثر:** طلبا Reception متزامنان يريان المقعد الأخير متاحًا، ثم يعتمدانه معًا.
- **الإصلاح:** نقل انتقال pending→approved وفحص السعة إلى RPC واحدة تقفل schedule (وبنفس lock ordering المستخدم في إنشاء الحجز)، أو transaction مع شرط ذري مناسب. أضف اختبار تزامن لآخر مقعد.
- **مهم:** وجود migration في git لا يثبت أنها مطبقة على Supabase الحي.

### P1-6: Redis منشور على المضيف بلا مصادقة ظاهرة

- **الدليل:** `docker-compose.yml:18-24` ينشر `6379:6379`؛ و`src/config/redis.js:3-9` لا يضبط كلمة مرور حين يستخدم host/port.
- **الأثر:** إن كان منفذ VPS غير محمي، يستطيع طرف خارجي قراءة/تعديل/مسح الكاش أو استهلاك Redis.
- **الإصلاح:** لا تنشر Redis إلى host العام (`expose`/شبكة Docker داخلية فقط)، فعّل ACL/password وTLS عند الحاجة، واقصر Security Group/Firewall. تحقق من `ss -lntp` وfirewall من بيئة الإنتاج.

### P1-7: pagination غير محدد بسقف

- **الدليل:** `src/utils/pagination.js:5-14` يقبل `limit` كما هو؛ مسارات عامة مثل `GET /api/doctors` في `src/routes/doctors.route.js:32` تعتمد عليه عبر خدمة القراءة.
- **الأثر:** طلب واحد بـ`limit` ضخم قد يحمّل كمية كبيرة في Supabase وNode، ويزيد أثر `exact count` والتوقيعات للصور.
- **الإصلاح:** validate/cap مركزي (مثل 100 أو حد مبرر لكل endpoint)، وارفض القيم السالبة/غير الصحيحة. اختبر أكبر حد مسموح واستجابة 400 لما فوقه.

### P1-8: حدود المعدل ليست موزعة وproxy موثوق بشكل واسع

- **الدليل:** limits في `src/middlewares/rateLimit.middleware.js:4-45` تستخدم store الافتراضي في الذاكرة؛ `src/app.js:35` يضع `trust proxy = 1`، وCompose ينشر backend على `5175:5175` (`docker-compose.yml:6-7`).
- **الأثر:** عند تعدد instances لا تتشارك الحدود. وإذا كان backend قابلًا للوصول المباشر، قد يُزوّر `X-Forwarded-For` لتجاوز حدود IP.
- **الإصلاح:** store موزع موثوق للـrate limit، وصرّح بعنوان/شبكة reverse proxy فقط أو امنع الوصول المباشر للمنفذ. اختبر rate limiting من instance متعددة ومن شبكة خارج proxy.

## عناصر P2 — ينبغي جدولتها مباشرة بعد P1

### P2-1: dashboard يسحب كل مبالغ الحجوزات المعتمدة إلى Node

- **الدليل:** `src/services/dashboard/read.service.js:57-95` ينفذ 13 query بالتوازي؛ `:89-95` يجلب جميع `total_amount` المعتمدة ثم يجمعها في الذاكرة (`:11-15`).
- **الأثر:** النمو التاريخي للحجوزات يرفع نقل البيانات والذاكرة ووقت cold cache بلا داعٍ.
- **الإصلاح:** RPC/SQL aggregation بـ`SUM` و`COUNT` على الخادم، ثم قياس `EXPLAIN ANALYZE` وإضافة فهارس فقط وفق الاستعلامات الفعلية. استخدم تاريخ Asia/Aden إن كان معنى “الشهر الحالي” تشغيليًا محليًا؛ الكود الحالي يعتمد ساعة الخادم.

### P2-2: حذف Redis بالنمط يستخدم `KEYS`

- **الدليل:** `src/services/cache.service.js:82-103` يستدعي `redis.keys(pattern)`.
- **الأثر:** `KEYS` عملية O(N) قد تحجب Redis عند نمو عدد المفاتيح.
- **الإصلاح:** استخدم `SCAN` cursor على دفعات، أو versioned cache namespaces/قوائم مفاتيح محدودة. قس زمن الإبطال تحت حجم cache المتوقع.

### P2-3: لا توجد مهلات أو circuit breaking لمزودي SMS/Push

- **الدليل:** `axios.post` في `src/services/whatsapp.service.js:16-40` و`fetch` في `src/services/notification.service.js:79-133` لا يحددان timeout/AbortSignal.
- **الأثر:** تعطل المزود قد يترك طلبات معلقة ويستهلك sockets؛ outbox نفسه يعالج 50 task تسلسليًا في `src/services/doctors/bookingNotificationOutbox.service.js:147-165`.
- **الإصلاح:** timeout صريح، retries/backoff مقيد، circuit breaker/metrics، والتوازي المحدود للـoutbox. حافظ على lease وعالج فشل إعادة الجدولة نفسه دون إسقاط بقية الدفعة.

### P2-4: Jobs داخل web process ولا يوجد shutdown منظم

- **الدليل:** `src/server.js:10-24` يبدأ ثلاثة cron jobs داخل `app.listen` ولا يوجد `SIGTERM`/`SIGINT` لإيقاف cron وإغلاق HTTP/Redis. كل instance سيشغّل jobs (`src/jobs/*.js`).
- **الأثر:** عند horizontal scaling قد تتكرر مهام التذكير/الإشعارات، وعند redeploy قد تُقطع requests أو تعاد المهام بصورة غير متوقعة.
- **الإصلاح:** افصل worker أو leader lock موزع، أضف graceful shutdown وhealth/readiness checks، واجعل المهام idempotent مع deduplication على مستوى قاعدة البيانات.

### P2-5: التسجيل والرصد غير كافيين لعمليات الإنتاج

- **الدليل:** سجلات `console.log/error` موزعة في `src` (مثال `src/server.js:11-23`) ولا يوجد request ID، logging structured، metrics، tracing، أو health endpoint ظاهر.
- **الأثر:** يصعب اكتشاف البطء، أخطاء jobs، وإسناد الطلبات دون احتمال تسجيل بيانات حساسة.
- **الإصلاح:** logger structured مع redaction، correlation/request ID، metrics للـlatency/5xx/Redis/outbox/provider، alerts، وhealth/readiness لا تكشف أسرارًا.

### P2-6: صورة Docker غير حتمية تمامًا

- **الدليل:** `Dockerfile:7` يستخدم `npm install` لا `npm ci`، والصورة مبنية على `node:22` (`Dockerfile:1`) بينما نتيجة الاختبار المحلي كانت Node `v26.13.1`.
- **الأثر:** اختلاف التبعيات أو إصدار Node بين build/test/runtime يقلل قابلية إعادة الإنتاج.
- **الإصلاح:** ثبّت إصدار Node المدعوم في CI وDocker، واستخدم `npm ci` مع lockfile مراجع في CI. لا يمكن الحكم على CVEs حاليًا لأن `npm audit` تعذر اتصاله بالregistry.

### P2-7: مسار تسجيل device token يسمح بإعادة ربط token معروف

- **الدليل:** route عام اختياري الحماية في `src/routes/devices.route.js:14-16`؛ و`registerDevice` يحدّث `user_id` لأي سجل بنفس `expo_push_token` في `src/services/device/management.service.js:25-47` دون إثبات ملكيته.
- **الأثر:** من يحصل على token لجهاز مستخدم آخر قد يعيد ربطه بحسابه/guest، فيؤثر في وصول إشعارات ذلك الجهاز.
- **الإصلاح:** عند وجود token مملوك لمستخدم آخر، لا تسمح بإعادة الربط من عميل غير موثق؛ صمّم انتقال الملكية بخطوة مصادقة مناسبة، وأضف validation للـplatform/token.

## P3 وتحسينات جودة

- `sort` القادم من العميل يمر مباشرة إلى `.order()` في خدمات users/doctors/ads/appointments (مثل `src/services/appointments/read.service.js:84-85`). استخدم allowlist لكل endpoint لتحسين correctness ومنع أخطاء/استعلامات غير لازمة.
- بحث appointments يبدأ بسلسلة استعلامات doctor ثم schedule، وفي `getAppointments` يمكن بناء `schedule_id.in()` عندما لا توجد نتائج. عالج الحالة كمصفوفة شروط كما هو مطبق في `getUserAppointments`.
- `resend-otp` و`resend-change-phone-otp` لا يظهر لهما validate middleware في `src/routes/auth.route.js:63,88-91`. طبّق schema قائمًا أو أضف validation متسقًا عند تنفيذ الإصلاحات.
- RLS وسياسات Storage وصلاحيات `service_role` لا يمكن مراجعتها من هذا المستودع؛ يلزم تصدير سياسات Supabase ومراجعتها قبل الإطلاق.

## مراجعة التدفقات والصلاحيات

| التدفق | التقييم | الدليل |
| --- | --- | --- |
| Admin / Reception / Patient | جيد جزئيًا | الدور والهوية يأتيان من JWT ثم user في الخادم (`auth.middleware.js`)، و`allowedTo` يقرأ الدور المخزن. يلزم إصلاح حالة الحساب. |
| Reception departments | جيد في المصدر | `getAuthorizedReceptionDepartmentIds` async و`restrictAppointmentsForReception` synchronous في `receptionAuthorization.service.js:24-40`؛ القائمة الفارغة تقيد إلى `[-1]`. |
| عرض/إدارة Reception لموعد واحد | جيد في المصدر | تحقق `assertReceptionAppointmentAccess` قبل القراءة/تغيير الحالة في read/status services. |
| Patient ownership | جيد جزئيًا | `getUserAppointments` يقيد بـ`user_id` من middleware؛ يلزم اختبار HTTP تكاملي فعلي. |
| إنشاء حجز | جيد مشروطًا بتطبيق migration | RPC تقفل doctor ثم schedule وتفحص capacity في migration booking. |
| اعتماد حجز | غير آمن للتزامن | P1-5. |
| Doctor role | يوجد اختبارات وحدة | الاختبارات الحالية تغطي حماية role، لكن يلزم integration against Supabase deployed. |

## التحجيم إلى 10,000 مستخدم

**المتاح:** Redis cache-aside، ضغط responses، image resizing، exact pagination، locking في RPC الإنشاء، وoutbox للإلغاء.

**ما يمنع الثقة بالتحجيم حاليًا:**

1. حد pagination غير موجود، وdashboard يجلب مجموعة تاريخية غير محدودة.
2. لا توجد نتائج load test صالحة؛ `load-test.js` ليس dependency-compatible مع `node --test`.
3. لا يمكن تقييم فهارس Supabase أو connection pool أو latency الشبكة دون البيئة الحية.
4. cron داخل backend لا يملك تنسيقًا موزعًا.

**خطة قياس قبل الإطلاق:** أنشئ staging ببيانات مجهّلة مشابهة للحجم، ثم نفّذ سيناريوهات login، قائمة الأطباء، إنشاء/قبول الحجز عند آخر مقعد، dashboard cold/warm، وoutbox عند فشل provider. اجمع p50/p95/p99، 5xx، DB CPU/slow queries، Redis latency/memory، وطول outbox. لا تعتمد فهرسًا جديدًا قبل `EXPLAIN ANALYZE` للـqueries الحقيقية.

## أول 10 تحسينات مرتبة

1. إزالة كل تسجيل لـOTP والأسرار، ومراجعة صلاحيات logs. **P0**
2. جعل password-reset expiry جزءًا ذريًا من reset. **P1**
3. إصلاح مقارنة phone OTP المنتهي واختبارها. **P1**
4. فرض `is_active` الموحد في login وكل middleware محمي. **P1**
5. نقل approval مع فحص السعة إلى RPC مقفلة واختبار تزامن. **P1**
6. إغلاق Redis عن المضيف العام وتأمين الشبكة/ACL. **P1**
7. فرض HTTPS cookie وproxy/ingress صحيحين. **P1**
8. إضافة سقف pagination وallowlists للـsort. **P1/P3**
9. تحويل dashboard إلى aggregation داخل PostgreSQL واستبدال `KEYS` بـ`SCAN` أو namespace versions. **P2**
10. فصل/تنسيق workers وإضافة timeouts، graceful shutdown، observability، وCI ثابت. **P2**

## خارطة طريق واقعية

### أسبوع 1: منع الاختراق وفقدان صحة البيانات

- إنجاز P0 وP1-1 إلى P1-5 مع unit + integration tests.
- تنفيذ migration approval atomically في staging، التحقق من وجود migrations السابقة والـgrants في Supabase، ثم خطة rollback.
- تأكيد HTTPS، Redis private-only، Firewall، وإعداد trusted proxy.

### أسبوع 2: ثبات الأداء والتشغيل

- pagination limits/sort allowlists، dashboard aggregate، وإصلاح cache invalidation.
- timeouts/provider retries، worker strategy، shutdown/health endpoints، structured logs وmetrics.
- اختبارات load/stress قابلة للتشغيل في CI؛ لا تترك `load-test.js` ضمن اكتشاف `node --test`.

### قبل الإطلاق التجاري

- مراجعة RLS/Storage/RPC grants، secret rotation، backup restore drill، monitoring/alert runbook، penetration test خارجي، وload test على staging بأحجام واقعية.

## التحقق المنفذ

| الأمر | النتيجة |
| --- | --- |
| `node --test test` | نجح: 39/39 اختبارًا. هذه اختبارات وحدة/عقود محلية، وليست تحققًا من Supabase/VPS الحي. |
| `npm test` | فشل: يكتشف `load-test.js` ويحتاج package `k6` غير المثبتة؛ مع ذلك مرّت الاختبارات الـ39 الفعلية. |
| `node --check` للملفات الحساسة | نجح للملفات التي فُحصت: app/server/auth/otp/password/appointments/dashboard/cache. |
| `npm audit --omit=dev --audit-level=high` | غير مكتمل: طلب registry فشل، لذلك **لا توجد نتيجة audit موثوقة** ولا يجوز الادعاء بأن الإنتاج خالٍ من CVE. |
| `git diff --check` | لا أخطاء whitespace جديدة من التدقيق. كانت `package.json` و`package-lock.json` معدلة مسبقًا ولم تُمس. |

## قائمة تحقق التشغيل قبل Go-Live

- [ ] لا يظهر OTP أو token أو password في logs أو APM.
- [ ] HTTPS مفروض وcookies `Secure`، وbackend/Redis غير مكشوفين مباشرة.
- [ ] migrations/RLS/Storage policies/RPC grants مدققة ومطبقة في Supabase الحي.
- [ ] قبول الحجز ذري تحت اختبار تزامن.
- [ ] `is_active` وphone verification مفروضان كما تقرره سياسة المنتج.
- [ ] pagination limits، timeout لكل provider، وrate limiting موزع ومختبر.
- [ ] backup وrestore drill ناجحان؛ monitoring وalerts وrunbook متاحة.
- [ ] load test قابل للتشغيل ونتائجه ضمن SLO متفق عليه.

