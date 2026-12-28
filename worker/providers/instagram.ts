import { ProviderError } from "./errors";
import { clientFields, expiresAt, requireApp } from "./http";
import {
  FB_GRAPH,
  graph,
  graphPaged,
  facebookAuthorizeUrl,
  facebookPages,
  facebookUserId,
  facebookUserToken,
  instagramCapabilities,
  instagramAccountMetrics,
  instagramCheck,
  instagramComment,
  instagramCreate,
  instagramMetricKeys,
  instagramPostMetrics,
  instagramSettingsFields,
  instagramValidate,
  type IgAccount,
} from "./meta-shared";
import type { AccountRecord, ConnectedAccount, Provider, ProviderContext } from "./types";

const SCOPES = [
  "instagram_basic",
  "instagram_content_publish",
  "instagram_manage_comments",
  "pages_show_list",
  "pages_read_engagement",
  "business_management",
  "instagram_manage_insights",
];
const METRICS_SCOPES = ["instagram_manage_insights"];

// Unified Login (documented Meta v27.0) is independent of Facebook Pages.
// Keep legacy Page login intact: only an explicit Unified Login configuration opts in.
const UNIFIED_GRAPH = "https://graph.facebook.com/v27.0";
const isUnified = (account: AccountRecord) => account.meta?.instagramLogin === "unified";
const graphHost = (account: AccountRecord) => isUnified(account) ? UNIFIED_GRAPH : FB_GRAPH;

function unifiedConfig(ctx: ProviderContext): string | undefined {
  const id = ctx.app.unifiedConfigId?.trim();
  if (id && ctx.app.configId) throw new ProviderError("Set only one Instagram login configuration ID", "invalid");
  if (id && !/^\d+$/.test(id)) throw new ProviderError("Instagram Unified Login configuration ID must be numeric", "invalid");
  return id || undefined;
}

function unifiedAuthorizeUrl(ctx: ProviderContext, state: string, configId: string): string {
  const u = new URL("https://www.facebook.com/dialog/oauth");
  u.searchParams.set("client_id", ctx.app.clientId);
  u.searchParams.set("config_id", configId);
  u.searchParams.set("redirect_uri", ctx.redirectUri);
  u.searchParams.set("state", state);
  u.searchParams.set("response_type", "code");
  u.searchParams.set("prompt", "login");
  return u.toString();
}

async function unifiedCallback(ctx: ProviderContext, code: string, configId: string): Promise<ConnectedAccount[]> {
  // The returned token is already a Business Integration System User Access Token;
  // do not exchange it for a Facebook user token or attempt to list Facebook Pages.
  const auth = await graph<{ access_token?: string; expires_in?: number }>(ctx, `${UNIFIED_GRAPH}/oauth/access_token`, {
    query: { client_id: ctx.app.clientId, client_secret: ctx.app.clientSecret, redirect_uri: ctx.redirectUri, code },
  });
  if (!auth.access_token) throw new ProviderError("Instagram Unified Login did not return an access token", "auth");
  const token = auth.access_token;
  const me = await graph<{ id?: string; client_business_id?: string }>(ctx, `${UNIFIED_GRAPH}/me`, {
    token, query: { fields: "client_business_id" },
  });
  if (!me.client_business_id) throw new ProviderError("Instagram Unified Login did not return a business portfolio ID", "invalid");
  const assigned = await graphPaged<{ id?: string; username?: string }>(ctx, `${UNIFIED_GRAPH}/me/assigned_instagram_accounts`, {
    token, query: { fields: "id,username" },
  });
  const accounts = [...new Map(assigned.filter((a) => a.id && a.username).map((a) => [String(a.id), a])).values()];
  if (!accounts.length) throw new ProviderError("No Instagram account was shared. Select your professional Instagram account and portfolio in the login dialog.", "invalid");
  return accounts.map((a) => ({
    externalId: String(a.id),
    name: a.username!,
    username: a.username!,
    profileUrl: `https://www.instagram.com/${a.username}/`,
    credentials: { accessToken: token },
    expiresAt: expiresAt(auth.expires_in),
    meta: { instagramLogin: "unified", clientBusinessId: String(me.client_business_id), configId, metaUserId: me.id ? String(me.id) : null },
  }));
}

interface PageWithIg {
  id: string;
  name: string;
  access_token?: string;
  instagram_business_account?: { id: string; username?: string; name?: string; profile_picture_url?: string };
}

// Use the Page token for legacy login or system-user token for Unified Login.
const igAccount = (account: AccountRecord): IgAccount => ({
  igUserId: account.externalId,
  token: account.credentials.accessToken as string,
  username: account.username,
});

/** Instagram professional accounts via legacy Page login or Meta Unified Login. */
export const instagram: Provider = {
  id: "instagram",
  name: "Instagram (Facebook / Unified login)",
  color: "E4405F",
  icon: "instagram",
  category: "social",
  auth: "oauth2",
  appFields: [
    ...clientFields("App ID", "App Secret"),
    {
      key: "configId",
      label: "Login for Business configuration ID",
      type: "text",
      help: "Legacy Page-based Facebook Login for Business only. Leave empty for Unified Login.",
    },
    {
      key: "unifiedConfigId",
      label: "Instagram Unified Login configuration ID",
      type: "text",
      help: "For new Meta apps. Use the config_id from Instagram API setup with Unified login. Do not also set the legacy configuration ID.",
    },
  ],
  docsUrl: "https://developers.facebook.com/apps",
  setupNotes: [
    "New Meta apps: use Instagram API with Unified Login. Requires a Business or Creator Instagram account in a business portfolio, not a Facebook Page.",
    "In *Use cases → Manage messaging & content on Instagram → API setup with Unified login*, create a configuration with Instagram assets, content publishing and required permissions. Do not select an ad account. Register `{{redirectUri}}` and copy the configuration ID into the Unified Login field (not the legacy field).",
    "Use the Meta App ID/Secret from *App settings → Basic*. For analytics enable instagram_manage_insights. Choose a non-expiring system-user access token if available; expiring tokens require reconnecting before expiry.",
    "Legacy Page-based login: requires a Business or Creator Instagram account linked to a Facebook Page you manage.",
    "1. Create an app at [developers.facebook.com/apps](https://developers.facebook.com/apps) (type **Business**) — the same app as Facebook Page works.",
    "2. Add **Facebook Login for Business** (or Facebook Login) and **Instagram Graph API**; add `{{redirectUri}}` to *Valid OAuth Redirect URIs*.",
    `3. Request the permissions ${SCOPES.map((s) => `\`${s}\``).join(", ")}.`,
    "4. Copy the App ID and App Secret from *App settings → Basic*. One account is added per linked Instagram account.",
    "In *App settings → Basic*, set the *Data deletion request URL* to the data deletion callback `{{baseUrl}}/oauth/meta/data-deletion` (and the *Privacy policy URL* to `{{baseUrl}}/privacy/`).",
    "Analytics need `instagram_manage_insights` (add it to your Login for Business configuration too); accounts connected before analytics existed must reconnect.",
  ].join("\n"),
  credentialFields: [],
  settingsFields: instagramSettingsFields,
  capabilities: instagramCapabilities,
  validate: instagramValidate,

  authorize(ctx, { state }) {
    requireApp(ctx, "Instagram", "clientId", "clientSecret");
    const unifiedId = unifiedConfig(ctx);
    return unifiedId ? unifiedAuthorizeUrl(ctx, state, unifiedId) : facebookAuthorizeUrl(ctx, state, SCOPES);
  },

  async callback(ctx, { code }) {
    requireApp(ctx, "Instagram", "clientId", "clientSecret");
    const unifiedId = unifiedConfig(ctx);
    if (unifiedId) return unifiedCallback(ctx, code, unifiedId);
    const { token } = await facebookUserToken(ctx, code);
    const pages = await facebookPages<PageWithIg>(
      ctx,
      token,
      "id,name,access_token,instagram_business_account{id,username,name,profile_picture_url}",
    );
    const linked = pages.filter((p) => p.instagram_business_account?.id && p.access_token);
    if (!linked.length)
      throw new ProviderError(
        "No Instagram professional account was found. Link an Instagram Business/Creator account to a Facebook Page and select that Page.",
        "invalid",
      );
    const metaUserId = await facebookUserId(ctx, token);
    return linked.map((p) => {
      const ig = p.instagram_business_account!;
      return {
        externalId: ig.id,
        name: ig.name || ig.username || p.name,
        username: ig.username ?? null,
        avatarUrl: ig.profile_picture_url ?? null,
        profileUrl: ig.username ? `https://www.instagram.com/${ig.username}/` : null,
        credentials: { accessToken: p.access_token },
        expiresAt: null,
        meta: { pageId: p.id, pageName: p.name, metaUserId },
      };
    });
  },

  async profile(ctx, account) {
    const res = await graph<{ profile_picture_url?: string }>(ctx, `${graphHost(account)}/${account.externalId}`, {
      token: account.credentials.accessToken as string,
      query: { fields: "profile_picture_url" },
    });
    return { avatarUrl: res.profile_picture_url ?? null };
  },

  publish: (ctx, account, post) => instagramCreate(ctx, graphHost(account), igAccount(account), post),
  checkStatus: (ctx, account, state) => instagramCheck(ctx, igAccount(account), state),
  reply: (ctx, account, target, post) => instagramComment(ctx, graphHost(account), igAccount(account), target.rootId, post),

  // Media insights through the Graph Batch API: one fetch for up to 50 media (story frames count one each).
  metrics: { ...instagramMetricKeys, batch: 50, scopes: METRICS_SCOPES },
  postMetrics: (ctx, account, items) =>
    instagramPostMetrics(ctx, { host: graphHost(account), token: account.credentials.accessToken as string, scopes: METRICS_SCOPES, batch: !isUnified(account) }, items),
  accountMetrics: (ctx, account) => instagramAccountMetrics(ctx, graphHost(account), account, METRICS_SCOPES),
};
