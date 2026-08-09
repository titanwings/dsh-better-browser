//#region lib/types/invariant.js
/** dsh-webbridge invariant helpers. */
function invariant(condition, message) {
	if (!condition) throw new Error(`dsh-webbridge: ${message}`);
}
//#endregion
export { invariant };
