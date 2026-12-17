import {supabase} from "../../config/supabase.js";
import {CACHE_KEYS, CACHE_TTL} from "../../config/cache.js";
import ApiError from "../../utils/ApiError.js";
import {getCache, setCache} from "../cache.service.js";

/**
 * Detects the PostgREST error returned when a deployed database is missing an RPC.
 *
 * @param {object|null} error - Supabase RPC error.
 * @returns {boolean} Whether the revenue aggregation RPC is unavailable.
 */
const isMissingRevenueTotalsRpc = (error) =>
    error?.code === "PGRST202" ||
    error?.message?.includes("get_dashboard_revenue_totals");

/**
 * Sums appointment amount snapshots returned by the temporary compatibility query.
 *
 * @param {Array<object>|null} appointments - Approved appointment rows.
 * @returns {number} Total appointment amount.
 */
const sumAppointmentAmounts = (appointments) =>
    (appointments || []).reduce(
        (total, appointment) => total + Number(appointment.total_amount || 0),
        0,
    );

/**
 * Retrieves revenue totals while remaining compatible with databases that have not
 * yet applied the aggregation migration.
 *
 * @param {string} firstDay - Current-month lower boundary used by existing metrics.
 * @returns {Promise<{totalRevenue: number, monthlyRevenue: number}>} Revenue totals.
 */
const getDashboardRevenueTotals = async (firstDay) => {
    const {data, error} = await supabase.rpc("get_dashboard_revenue_totals");

    if (!error) {
        return {
            totalRevenue: Number(data?.[0]?.total_revenue || 0),
            monthlyRevenue: Number(data?.[0]?.monthly_revenue || 0),
        };
    }

    if (!isMissingRevenueTotalsRpc(error)) {
        throw new ApiError("حدث خطأ أثناء جلب إجمالي مبالغ الحجوزات", 500);
    }

    // 1. Preserve dashboard availability until the versioned SQL migration is applied.
    const [approvedResult, monthlyResult] = await Promise.all([
        supabase
            .from("appointment")
            .select("total_amount")
            .eq("status", "approved"),
        supabase
            .from("appointment")
            .select("total_amount")
            .eq("status", "approved")
            .gte("created_at", firstDay),
    ]);

    if (approvedResult.error || monthlyResult.error) {
        throw new ApiError("حدث خطأ أثناء جلب إجمالي مبالغ الحجوزات", 500);
    }

    return {
        totalRevenue: sumAppointmentAmounts(approvedResult.data),
        monthlyRevenue: sumAppointmentAmounts(monthlyResult.data),
    };
};

/**
 * Retrieves cached or calculated dashboard statistics.
 *
 * @returns {Promise<{message: string, results: object}>} Dashboard metrics.
 */
export const statisticsDashboard = async () => {
    const cachedStatistics = await getCache(CACHE_KEYS.DASHBOARD);

    if (cachedStatistics) {
        return {
            message: "تم جلب البيانات من Redis",
            results: cachedStatistics,
        };
    }

    // Preserve the existing current-month boundary calculation.
    const firstDayOfMonth = new Date();
    firstDayOfMonth.setDate(1);
    firstDayOfMonth.setHours(0, 0, 0, 0);
    const firstDay = firstDayOfMonth.toISOString();

    const [
        {count: numberUsers, error: userError},
        {count: numberDoctors, error: doctorError},
        {count: numberDepartments, error: departmentError},
        {count: numberAds, error: adsError},
        {count: numberAppointments, error: appointmentError},
        {count: acceptedAppointments, error: acceptedError},
        {count: pendingAppointments, error: pendingError},
        {count: rejectedAppointments, error: rejectedError},
        {count: cancelledAppointments, error: cancelledError},
        {count: appointmentsThisMonth, error: monthAppointmentsError},
        {
            count: acceptedAppointmentsThisMonth,
            error: acceptedThisMonthError,
        },
    ] = await Promise.all([
        supabase.from("user").select("*", {count: "exact", head: true}),
        supabase.from("doctor").select("*", {count: "exact", head: true}),
        supabase.from("department").select("*", {count: "exact", head: true}),
        supabase.from("ads").select("*", {count: "exact", head: true}),
        supabase.from("appointment").select("*", {count: "exact", head: true}),
        supabase
            .from("appointment")
            .select("*", {count: "exact", head: true})
            .eq("status", "approved"),
        supabase
            .from("appointment")
            .select("*", {count: "exact", head: true})
            .eq("status", "pending"),
        supabase
            .from("appointment")
            .select("*", {count: "exact", head: true})
            .eq("status", "rejected"),
        supabase
            .from("appointment")
            .select("*", {count: "exact", head: true})
            .eq("status", "cancelled"),
        supabase
            .from("appointment")
            .select("*", {count: "exact", head: true})
            .gte("created_at", firstDay),
        supabase
            .from("appointment")
            .select("*", {count: "exact", head: true})
            .eq("status", "approved")
            .gte("created_at", firstDay),
    ]);

    if (userError) throw new ApiError("حدث خطأ أثناء جلب عدد المستخدمين", 500);
    if (doctorError) throw new ApiError("حدث خطأ أثناء جلب عدد الأطباء", 500);
    if (departmentError) throw new ApiError("حدث خطأ أثناء جلب عدد الأقسام", 500);
    if (adsError) throw new ApiError("حدث خطأ أثناء جلب عدد الإعلانات", 500);
    if (appointmentError) throw new ApiError("حدث خطأ أثناء جلب عدد الحجوزات", 500);
    if (acceptedError) throw new ApiError("حدث خطأ أثناء جلب الحجوزات المقبولة", 500);
    if (pendingError) throw new ApiError("حدث خطأ أثناء جلب الحجوزات قيد المراجعة", 500);
    if (rejectedError) throw new ApiError("حدث خطأ أثناء جلب الحجوزات المرفوضة", 500);
    if (cancelledError) throw new ApiError("حدث خطأ أثناء جلب الحجوزات الملغية", 500);
    if (monthAppointmentsError) throw new ApiError("حدث خطأ أثناء جلب حجوزات هذا الشهر", 500);
    if (acceptedThisMonthError) {
        throw new ApiError("حدث خطأ أثناء جلب الحجوزات المقبولة لهذا الشهر", 500);
    }
    const {totalRevenue, monthlyRevenue} = await getDashboardRevenueTotals(firstDay);

    const results = {
        numberUsers,
        numberDoctors,
        numberDepartments,
        numberAds,
        numberAppointments,
        acceptedAppointments,
        pendingAppointments,
        rejectedAppointments,
        cancelledAppointments,
        appointmentsThisMonth,
        acceptedAppointmentsThisMonth,
        totalRevenue,
        monthlyRevenue,
    };

    await setCache(CACHE_KEYS.DASHBOARD, results, CACHE_TTL.DASHBOARD);

    return {message: "تم جلب البيانات بنجاح", results};
};

/**
 * Retrieves cached or calculated monthly appointment chart data.
 *
 * @param {number|string|undefined} requestedYear - Optional chart year.
 * @param {number|string|undefined} requestedMonth - Optional chart month (1-12).
 * @returns {Promise<{message: string, year: number, month: number|null, results: object[], statistics: object}>}
 */
export const appointmentsChart = async (requestedYear, requestedMonth) => {
    const currentDate = new Date();
    const currentYear = currentDate.getFullYear();
    const parsedYear = Number(requestedYear);
    const year = Number.isInteger(parsedYear) && parsedYear >= 2000 && parsedYear <= 2100
        ? parsedYear
        : currentYear;
    const hasRequestedMonth = requestedMonth !== undefined && requestedMonth !== "";
    const parsedMonth = Number(requestedMonth);

    if (hasRequestedMonth && (!Number.isInteger(parsedMonth) || parsedMonth < 1 || parsedMonth > 12)) {
        throw new ApiError("الشهر المحدد غير صالح", 400);
    }

    const month = hasRequestedMonth ? parsedMonth : null;
    const cacheKey = `${CACHE_KEYS.APPOINTMENTS_CHART}:${year}:${month ?? "all"}`;
    const cachedChart = await getCache(cacheKey);

    if (cachedChart) {
        return {message: "تم جلب البيانات من Redis", year, month, ...cachedChart};
    }

    const {data, error} = await supabase.rpc("get_appointments_by_month", {
        selected_year: year,
    });

    if (error) {
        throw new ApiError("حدث خطأ أثناء جلب بيانات الرسم البياني", 500);
    }

    const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    const totalsByMonth = new Map(
        (data || []).map((item) => [item.month_number, Number(item.total) || 0]),
    );
    const allMonths = monthNames.map((month_name, index) => ({
        month_number: index + 1,
        month_name,
        total: totalsByMonth.get(index + 1) ?? 0,
    }));
    const results = month
        ? allMonths.filter((item) => item.month_number === month)
        : allMonths;
    const selectedMonth = month ?? (year === currentYear ? currentDate.getMonth() + 1 : 12);
    const currentMonthAppointments =
        totalsByMonth.get(selectedMonth) ?? 0;
    const previousMonthAppointments =
        selectedMonth > 1 ? totalsByMonth.get(selectedMonth - 1) ?? 0 : 0;
    let growth = 0;

    if (previousMonthAppointments > 0) {
        growth = Number(
            (
                ((currentMonthAppointments - previousMonthAppointments) /
                    previousMonthAppointments) *
                100
            ).toFixed(1),
        );
    }

    const response = {
        results,
        statistics: {
            currentMonthAppointments,
            previousMonthAppointments,
            growth,
        },
    };

    await setCache(cacheKey, response, CACHE_TTL.DASHBOARD);

    return {message: "تم جلب البيانات بنجاح", year, month, ...response};
};
