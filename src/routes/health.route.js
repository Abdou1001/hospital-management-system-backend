import express from "express";
import {redis} from "../config/redis.js";

const router = express.Router();

/**
 * Reports whether the HTTP process is running without exposing infrastructure details.
 *
 * @route GET /health
 * @access Public
 */
router.get("/health", (req, res) => {
    res.status(200).json({status: "ok"});
});

/**
 * Reports whether dependencies needed for normal cached operation are ready.
 *
 * @route GET /ready
 * @access Public
 */
router.get("/ready", (req, res) => {
    if (redis.status !== "ready") {
        return res.status(503).json({status: "not_ready"});
    }

    res.status(200).json({status: "ready"});
});

export default router;
