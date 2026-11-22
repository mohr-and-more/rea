/**
 * The one declaration of the fidelity scope: its packaged path and the lines
 * every package document prints. The build, the reproducer and the audit README
 * all read this module, so the path and wording cannot drift between them.
 */

/** Package-relative path of the separate scope artifact. */
export const FIDELITY_SCOPE_FILE = "audit/fidelity-scope.json";

/** The declared fidelity scope, worded once for every packaged document. */
export function scopeLines(scope) {
  return [
    `Geprüfter Rebuild: ${scope.basis}. Original zugänglich: ${scope.original_accessible ? "ja" : "nein"}.`,
    scope.proves,
    `Nicht belegt: ${scope.does_not_prove.join(" ")}`,
  ];
}
