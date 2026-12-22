import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const profile = v.object({
  id: v.string(),
  username: v.union(v.string(), v.null()),
  name: v.union(v.string(), v.null()),
});

export default defineSchema({
  snapshots: defineTable({
    importId: v.string(), subjectId: v.string(), snapshotAt: v.number(),
    digest: v.string(), total: v.number(), received: v.number(), complete: v.boolean(),
  }).index("by_time", ["complete", "snapshotAt"]).index("by_import", ["importId"])
    .index("by_subject", ["subjectId", "complete", "snapshotAt"]),
  profiles: defineTable({
    snapshot: v.id("snapshots"), snapshotAt: v.number(), ...profile.fields,
  }).index("by_user", ["id", "snapshotAt"])
    .index("by_username", ["username", "snapshotAt"])
    .index("by_snapshot", ["snapshot", "id"]),
  follows: defineTable({
    snapshot: v.id("snapshots"), direction: v.optional(v.string()), source: v.string(), target: v.string(),
  }).index("by_snapshot", ["snapshot"]).index("by_source", ["snapshot", "source"])
    .index("by_target", ["snapshot", "target"]),
});
