import AsyncHandler from "express-async-handler";


export const validate = (schema) => AsyncHandler(async (req, res, next) => {

    await schema.parseAsync(
        req.body
    );

    next();
});

/**
 * Validates `req.query` against a Zod schema and attaches the parsed result.
 *
 * @param {import("zod").ZodType} schema - Zod schema for query parameters.
 * @returns {import("express").RequestHandler}
 */
export const validateQuery = (schema) => AsyncHandler(async (req, res, next) => {
    req.validatedQuery = await schema.parseAsync(req.query);

    next();
});