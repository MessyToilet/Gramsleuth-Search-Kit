import { test, expect, vi } from "vitest";
import { convexTest } from "convex-test";
import { anyApi } from "convex/server";
import schema from "./convex/schema";

test("authenticated batches, retries, conflicts and history", async () => {
  vi.stubEnv("GRAMSLEUTH_CONVEX_TOKEN", "test");
  const t = convexTest(schema, import.meta.glob("./convex/**/*.js"));
  const subject = { id: "1", username: "a", name: null };
  const profile = { ...subject, id: "2", username: "b" };
  const base = { subject, importId: "one", snapshotAt: 1, digest: "a",
    offset: 0, total: 2, rows: [{ direction: "following", profile }] };
  const post = (args, token = "test") => t.fetch("/snapshots", {
    method: "POST", headers: { Authorization: "Bearer " + token },
    body: JSON.stringify({ ...base, ...args }),
  }).then(r => r.status);
  const latest = () => t.query(anyApi.snapshots.latest, { subjectId: "1" });
  expect(await post({}, "bad")).toBe(401);
  expect(await post({ offset: 1 })).toBe(409);
  expect(await post({})).toBe(200);
  const read = (snapshot, token = "test") => t.fetch("/snapshots/read", {
    method: "POST", headers: { Authorization: "Bearer " + token },
    body: JSON.stringify({ snapshot, cursor: null }),
  });
  expect((await read(undefined, "bad")).status).toBe(401);
  expect((await (await read()).json()).page).toEqual([]);
  expect(await latest()).toBeNull();
  expect(await post({})).toBe(200);
  expect(await post({ digest: "b" })).toBe(409);
  expect(await post({ offset: 1, rows: [{ direction: "followers", profile }] })).toBe(200);
  const [header] = (await (await read()).json()).page;
  const result = await (await read(header.snapshot)).json();
  expect(result.subject).toEqual(subject);
  expect(result.page).toEqual([...base.rows, { direction: "followers", profile }]);
  expect((await latest()).received).toBe(2);
  await t.run(async ({ db }) => {
    expect(await db.query("profiles").collect()).toHaveLength(2);
    expect((await db.query("follows").collect()).map(e => [e.source, e.target]))
      .toEqual([["1","2"],["2","1"]]);
  });
  expect(await post({ importId: "two", snapshotAt: 2, rows: [], total: 0 })).toBe(200);
  expect((await latest()).importId).toBe("two");
  expect(await t.run(({ db }) => db.query("snapshots").collect())).toHaveLength(2);
});

