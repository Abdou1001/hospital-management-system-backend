import {setTimeout as delay} from "node:timers/promises";

// PostgREST could not obtain a connection, or PostgreSQL rolled back the
// entire transaction. A missing response or a generic 5xx is not proof of either.
const retryableCodes = new Set(["PGRST000", "PGRST001", "PGRST002", "PGRST003", "40001", "40P01"]);

/** Retry a single database transaction once, never the surrounding side effects. */
export const runDatabaseWrite = async (write) => {
    const result = await write();
    if (!retryableCodes.has(result.error?.code)) return result;

    await delay(150);
    return write();
};
