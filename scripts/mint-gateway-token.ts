// Mints a service token for an Edge Gateway: it can read one organisation's modality worklists and post MPPS, nothing else.
//   RM_TOKEN_SECRET=... node scripts/mint-gateway-token.ts <orgId> [days, default 30, max 90]
// The token is printed once. Store it in the gateway's secret store; rotate by minting a new one (tokens expire).
import { TokenService } from "../apps/api/src/auth.ts";
const [orgId, daysArg] = process.argv.slice(2);
if (!orgId || !process.env.RM_TOKEN_SECRET) throw new Error("usage: RM_TOKEN_SECRET=... node scripts/mint-gateway-token.ts <orgId> [days]");
const days = Math.min(90, Math.max(1, Number(daysArg ?? 30)));
console.log(new TokenService(process.env.RM_TOKEN_SECRET).sign({ userId: `edge-gateway:${orgId}`, orgId, role: "SERVICE", permissions: ["radiology.gateway"], departmentIds: "*" }, days * 86400));
