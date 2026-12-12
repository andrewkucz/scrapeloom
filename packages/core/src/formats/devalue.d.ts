/**
 * Decoder for devalue's `stringify` / `unflatten` format (devalue 4–5), as used
 * by Nuxt 3's `<script id="__NUXT_DATA__">` and SvelteKit's data payloads.
 * https://github.com/sveltejs/devalue
 *
 * The payload is a JSON array of values; the first entry is the root and
 * numbers inside objects/arrays are indices into the array. Tagged arrays
 * (`["Date", "…"]`, `["Map", k, v, …]`) encode rich types. Unknown tags (custom
 * reducers such as Nuxt's `ShallowReactive`, `Ref`, `NuxtError`) are unwrapped
 * to their first argument — they are all reactivity/marker wrappers.
 */
export declare function decodeDevalue(parsed: unknown): unknown;
