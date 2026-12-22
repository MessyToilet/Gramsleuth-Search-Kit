import { anyApi, httpActionGeneric, httpRouter } from "convex/server";

const http = httpRouter();
http.route({
  path: "/snapshots",
  method: "POST",
  handler: httpActionGeneric(async (ctx, req) => {
    const token = process.env.GRAMSLEUTH_CONVEX_TOKEN;
    if (!token || req.headers.get("Authorization") !== "Bearer " + token)
      return new Response(null, { status: 401 });
    const body = await req.json().catch(() => null);
    if (!body) return new Response(null, { status: 400 });
    const accepted = await ctx.runMutation(anyApi.snapshots.append, body);
    return Response.json({ accepted }, { status: accepted ? 200 : 409 });
  }),
});
http.route({
  path: "/snapshots/read",
  method: "POST",
  handler: httpActionGeneric(async (ctx, req) => {
    const token = process.env.GRAMSLEUTH_CONVEX_TOKEN;
    if (!token || req.headers.get("Authorization") !== "Bearer " + token)
      return new Response(null, { status: 401 });
    const body = await req.json();
    return Response.json(await ctx.runQuery(anyApi.snapshots.read, body));
  }),
});
export default http;
