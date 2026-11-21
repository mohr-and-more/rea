import assert from "node:assert/strict";
import { test } from "vitest";
import { transcriptClient, transcriptOf } from "./transcript-client.mjs";

const envelope = {
  normalized_result: {
    steps: [{ after_url: "https://shop.test/" }],
    events: {
      items: [
        {
          kind: "request",
          transaction_id: "r1",
          method: "GET",
          url: { url: "https://shop.test/api/orders" },
        },
        {
          kind: "response",
          transaction_id: "r1",
          status: 201,
          url: { url: "https://shop.test/api/orders" },
        },
      ],
    },
  },
};

test("the transcript reads the evidence envelope's normalized capture", async () => {
  const transactions = transcriptOf(envelope);
  assert.deepEqual(
    transactions.map((entry) => [entry.source, entry.method, entry.status]),
    [
      ["navigation", "GET", null],
      ["network", "GET", 201],
    ],
  );

  const request = await transcriptClient(envelope)({
    selector: { type: "request", index: 0 },
  });
  assert.equal(request.status, 201);
  assert.equal(request.url, "https://shop.test/api/orders");
});

test("the transcript still reads a direct capture object", () => {
  const transactions = transcriptOf({
    steps: [{ after_url: "https://shop.test/" }],
    events: { items: [] },
  });
  assert.equal(transactions.length, 1);
  assert.equal(transactions[0].url, "https://shop.test/");
});
