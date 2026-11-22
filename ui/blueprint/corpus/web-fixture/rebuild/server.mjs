/**
 * Local runtime for the rebuilt Shop page (build step 1).
 *
 * Routes come from `specs/logic.md` and `flows/flows.json`: the capture visited
 * `/` and the DOM links to `/orders`. The API route is the recorded request
 * `GET https://shop.test/api/orders` with status 200; the capture records no
 * response body, so the payload below is an assumption (see REBUILD-NOTES.md),
 * not something the package observed.
 */
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));

const read = (name) => readFile(join(ROOT, name), "utf8");

const ORDERS_PAGE = `<!doctype html>
<html lang="de">
  <head>
    <meta charset="utf-8" />
    <title>Bestellungen</title>
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <main>
      <h1>Bestellungen</h1>
      <a href="/">Zurück zum Shop</a>
    </main>
  </body>
</html>
`;

function send(response, status, type, body) {
  response.writeHead(status, {
    "content-type": type,
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
}

const server = createServer(async (request, response) => {
  const { pathname } = new URL(request.url ?? "/", "http://127.0.0.1");
  try {
    if (request.method === "GET" && pathname === "/") {
      send(response, 200, "text/html; charset=utf-8", await read("index.html"));
      return;
    }
    if (request.method === "GET" && pathname === "/orders") {
      send(response, 200, "text/html; charset=utf-8", ORDERS_PAGE);
      return;
    }
    if (request.method === "GET" && pathname === "/api/orders") {
      send(response, 200, "application/json; charset=utf-8", "[]\n");
      return;
    }
    if (request.method === "GET" && pathname === "/styles.css") {
      send(response, 200, "text/css; charset=utf-8", await read("styles.css"));
      return;
    }
    if (request.method === "GET" && pathname === "/app.js") {
      send(
        response,
        200,
        "text/javascript; charset=utf-8",
        await read("app.js"),
      );
      return;
    }
    send(response, 404, "text/plain; charset=utf-8", "Nicht gefunden\n");
  } catch (error) {
    send(
      response,
      500,
      "text/plain; charset=utf-8",
      `${error instanceof Error ? error.message : String(error)}\n`,
    );
  }
});

const port = Number(process.env.PORT || 3000);
server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`Shop-Rebuild: http://127.0.0.1:${port}/\n`);
});
