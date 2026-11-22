/**
 * Interaction layer for the rebuilt Shop page (build step 5).
 *
 * The capture records one request, `GET /api/orders`, and one interactive
 * control, `#buy`. It does not record which handler fired the request; binding
 * the button to that recorded call is an assumption documented in
 * REBUILD-NOTES.md. No storage keys were observed, so nothing is persisted.
 */
const buy = document.querySelector("#buy");

buy?.addEventListener("click", async () => {
  buy.disabled = true;
  try {
    await fetch("/api/orders");
  } finally {
    buy.disabled = false;
  }
});
