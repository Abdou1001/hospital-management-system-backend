import ApiError from "./ApiError.js";

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

/**
 * Parses one positive integer query parameter.
 *
 * @param {unknown} value - Submitted query value.
 * @param {string} field - User-facing parameter name.
 * @param {number} fallback - Value used when the parameter is omitted.
 * @param {number} maximum - Largest accepted value.
 * @returns {number} Validated integer.
 */
const parsePositiveInteger = (value, field, fallback, maximum) => {
    if (value === undefined || value === "") return fallback;

    if (!/^\d+$/.test(String(value))) {
        throw new ApiError(`${field} يجب أن يكون رقمًا صحيحًا موجبًا`, 400);
    }

    const parsedValue = Number(value);

    if (!Number.isSafeInteger(parsedValue) || parsedValue < 1 || parsedValue > maximum) {
        throw new ApiError(`${field} خارج النطاق المسموح`, 400);
    }

    return parsedValue;
};

/**
 * Builds validated offset pagination values from query parameters.
 *
 * @param {object} query - Express query object.
 * @returns {{page: number, limit: number, from: number, to: number}} Pagination values.
 */
export const paginateQuery = (query) => {
    const page = parsePositiveInteger(query.page, "رقم الصفحة", 1, Number.MAX_SAFE_INTEGER);
    const limit = parsePositiveInteger(query.limit, "عدد النتائج", DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE);
    const from = (page - 1) * limit;

    if (!Number.isSafeInteger(from)) {
        throw new ApiError("رقم الصفحة خارج النطاق المسموح", 400);
    }

    return {page, limit, from, to: from + limit - 1};
};

/**
 * Builds validated offset pagination values from an Express request.
 *
 * @param {object} req - Express request.
 * @returns {{page: number, limit: number, from: number, to: number}} Pagination values.
 */
export const paginate = (req) => paginateQuery(req.query);


// @Desc Create pagination response
export const paginationResult = (
    page,
    limit,
    count
) => {

    const totalPages = Math.ceil(count / limit);

    return {
        page,
        limit,

        totalResults: count,
        totalPages,

        nextPage:
            page < totalPages
                ? page + 1
                : null,

        prevPage:
            page > 1
                ? page - 1
                : null,
    };
};
