/** dsh-webbridge invariant helpers. */
export function invariant(condition, message) {
    if (!condition)
        throw new Error(`dsh-webbridge: ${message}`);
}
