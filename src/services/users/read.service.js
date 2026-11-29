import {supabase} from "../../config/supabase.js";
import ApiError from "../../utils/ApiError.js";
import {paginateQuery, paginationResult} from "../../utils/pagination.js";

const selectedColumns = `user_id,full_name,email,role,date_of_birth,gender,phone_number,created_at,is_active`;

/** Retrieves paginated users with the existing filters and sorting. */
export const getUsersInfo = async (queryParams) => {
    const {page, limit, from, to} = paginateQuery(queryParams);
    const {keyword = "", role, gender, is_active, sort = "-created_at"} = queryParams;

    let query = supabase
        .from("user")
        .select(selectedColumns, {count: "exact"})
        .or(`full_name.ilike.%${keyword}%,email.ilike.%${keyword}%,phone_number.ilike.%${keyword}%`);

    if (role) query = query.eq("role", role);
    if (gender) query = query.eq("gender", gender);
    if (is_active) query = query.eq("is_active", is_active);

    const sortField = sort.startsWith("-") ? sort.substring(1) : sort;
    if (!["created_at", "full_name", "email", "role", "phone_number"].includes(sortField)) {
        throw new ApiError("حقل الترتيب غير صالح", 400);
    }

    query = query.order(sortField, {
        ascending: !sort.startsWith("-"),
    });

    const {data: users, error, count} = await query.range(from, to);

    if (error) {
        throw new ApiError("حدث خطأ أثناء جلب المستخدمين", 500);
    }

    return {
        message: "تم جلب البيانات بنجاح",
        pagination: paginationResult(page, limit, count),
        results: users,
    };
};

/** Retrieves one user by ID. */
export const getOneUserInfo = async (id) => {
    const {data: user, error} = await supabase
        .from("user")
        .select(selectedColumns)
        .eq("user_id", id)
        .single();

    if (!user || error) {
        throw new ApiError("المستخدم غير موجود", 404);
    }

    return user;
};

/** Retrieves the authenticated user's profile. */
export const getMyProfile = async (userId) => {
    const {data: user, error} = await supabase
        .from("user")
        .select(selectedColumns)
        .eq("user_id", userId)
        .single();

    if (!user || error) {
        throw new ApiError("المستخدم غير موجود", 404);
    }

    return user;
};
