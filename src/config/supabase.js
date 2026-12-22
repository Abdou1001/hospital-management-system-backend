import {createClient} from "@supabase/supabase-js";

export const supabase = createClient(
    process.env.SUPABASE_URL,
    process.env.SUPABASE_SERVICE_ROLE_KEY,
    {
        global: {
            // Bound storage and PostgREST calls without retrying writes.
            fetch: (input, init = {}) => {
                const timeout = AbortSignal.timeout(15000);
                const signal = init.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
                return fetch(input, {...init, signal});
            },
        },
    },
);
