import { internalMutationGeneric, internalQueryGeneric } from "convex/server";
import { v } from "convex/values";
import { profile } from "./schema";

export const append = internalMutationGeneric({
  args: {
    importId: v.string(), snapshotAt: v.number(), subject: profile, digest: v.string(),
    offset: v.number(), total: v.number(),
    rows: v.array(v.object({
      direction: v.union(v.literal("following"), v.literal("followers")), profile,
    })),
  },
  handler: async ({ db }, { importId, snapshotAt, subject, digest, offset, total, rows }) => {
    if (![offset, total, snapshotAt].every(n => Number.isSafeInteger(n) && n >= 0)
        || offset + rows.length > total || rows.length > 100 || (total && !rows.length))
      return false;
    const prior = await db.query("snapshots")
      .withIndex("by_import", q => q.eq("importId", importId)).unique();
    if (prior) {
      if (prior.digest !== digest || prior.total !== total || prior.subjectId !== subject.id
          || prior.snapshotAt !== snapshotAt) return false;
      if (offset < prior.received || prior.complete) return offset + rows.length <= prior.received;
    }
    if (offset !== (prior?.received ?? 0)) return false;
    const received = offset + rows.length;
    const progress = { received, complete: received === total };
    const snapshot = prior?._id ?? await db.insert("snapshots", {
      importId, subjectId: subject.id, snapshotAt, digest, total, ...progress,
    });
    if (prior) await db.patch(snapshot, progress);
    else await db.insert("profiles", { snapshot, snapshotAt, ...subject });
    for (const { direction, profile: user } of rows) {
      const existing = await db.query("profiles").withIndex("by_snapshot",
        q => q.eq("snapshot", snapshot).eq("id", user.id)).first();
      if (!existing) await db.insert("profiles", { snapshot, snapshotAt, ...user });
      const [source, target] = direction === "following"
        ? [subject.id, user.id] : [user.id, subject.id];
      await db.insert("follows", { snapshot, source, target, direction });
    }
    return true;
  },
});

export const latest = internalQueryGeneric({
  args: { subjectId: v.string() },
  handler: ({ db }, { subjectId }) => db.query("snapshots")
    .withIndex("by_subject", q => q.eq("subjectId", subjectId).eq("complete", true))
    .order("desc").first(),
});

export const read = internalQueryGeneric({
  args: { cursor: v.union(v.null(), v.string()), snapshot: v.optional(v.id("snapshots")) },
  handler: async ({ db }, { cursor, snapshot }) => {
    const options = { cursor, numItems: 50 };
    if (!snapshot) {
      const result = await db.query("snapshots")
        .withIndex("by_time", q => q.eq("complete", true)).paginate(options);
      return { ...result, page: result.page.map(({ _id, importId, snapshotAt, total }) =>
        ({ snapshot: _id, importId, snapshotAt, total })) };
    }
    const record = await db.get(snapshot);
    if (!record?.complete) throw new Error("Incomplete snapshot");
    const profileFor = async id => {
      const { username, name } = await db.query("profiles").withIndex("by_snapshot",
        q => q.eq("snapshot", snapshot).eq("id", id)).unique();
      return { id, username, name };
    };
    const result = await db.query("follows")
      .withIndex("by_snapshot", q => q.eq("snapshot", snapshot)).paginate(options);
    const page = await Promise.all(result.page.map(async edge => {
      const direction = edge.direction ?? (edge.source === record.subjectId ? "following" : "followers");
      return { direction, profile: await profileFor(direction === "following" ? edge.target : edge.source) };
    }));
    return { ...result, subject: await profileFor(record.subjectId), page };
  },
});
