/**
 * AI and third-party service inventory (spec §5.4, plan task 5).
 *
 * A blueprint that lists DOM and requests but silently drops the AI provider or
 * payment host is not reproducible. This module turns the capture, the request
 * list and the scanned source into one typed inventory:
 *
 * - every foreign host is either assigned to a known provider/service or kept
 *   as an explicit `unknowns` entry with an `assumed` call,
 * - every source hit carries file, line and (when resolvable) function,
 * - models are only recorded when a provider pattern or a `model` assignment
 *   names them; a provider call without a model says so,
 * - a confirmed AI absence is only recorded when the capture is complete and
 *   at least one script/source file was scanned. Otherwise the absence is an
 *   assumption with a blocking gap, never a silent omission.
 *
 * Host paths never enter the record: source paths are package-relative or a
 * readable folder name, and request URLs are the captured absolute URLs.
 */

import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { extname, join } from "node:path";

export const SERVICES_SCHEMA = "rea.services";
export const SERVICES_SCHEMA_VERSION = 1;

const TEXT_EXTENSIONS = new Set([
  ".js",
  ".mjs",
  ".cjs",
  ".jsx",
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".html",
  ".htm",
  ".json",
  ".md",
  ".txt",
  ".css",
  ".xml",
  ".yml",
  ".yaml",
  ".toml",
  ".webmanifest",
  ".map",
]);

const SKIP_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  ".cache",
  "dist",
  "build",
  "coverage",
]);

const TLDs = new Set(
  (
    "com net org io ai app dev cloud co tools sh so me xyz tech site online " +
    "store shop blog page link live news world space website agency solutions " +
    "services systems network digital studio design media group team email " +
    "de at ch eu uk us ca au nz jp cn in br fr nl se no fi dk pl ru es it pt " +
    "cz gr il kr sg hk tw za mx ar cl id my ph th vn tr ua ro hu bg hr sk si " +
    "lt lv ee is ie"
  ).split(/\s+/),
);

/** Documentation and vocabulary hosts are never service calls. */
const IGNORED_HOSTS = new Set([
  "www.w3.org",
  "w3.org",
  "schema.org",
  "json-schema.org",
  "developer.mozilla.org",
  "www.ietf.org",
  "ietf.org",
  "www.rfc-editor.org",
  "rfc-editor.org",
  "www.whatwg.org",
  "whatwg.org",
  "web.dev",
  "caniuse.com",
  "github.com",
  "raw.githubusercontent.com",
  "gist.github.com",
  "stackoverflow.com",
  "www.npmjs.com",
  "npmjs.com",
  "nodejs.org",
  "react.dev",
  "vuejs.org",
  "svelte.dev",
  "tailwindcss.com",
  "example.com",
  "example.org",
  "localhost",
  "127.0.0.1",
  "0.0.0.0",
  "::1",
]);

const urlPattern = /https?:\/\/[^\s"'`<>)\]}]+/gi;
const quotedPattern = /(["'`])((?:\\.|(?!\1)[^\\])*?)\1/gs;
const modelAssignmentPattern = /["']?model["']?\s*[:=]\s*["']([^"']+)["']/gi;
const networkContextPattern =
  /\b(?:fetch|axios|XMLHttpRequest|WebSocket|EventSource|sendBeacon|baseURL|base_url|endpoint|apiKey|api_key|Authorization|Bearer|model|completion|chat|embedding|generateContent|invoke|request)\b/i;
const fileLikePattern =
  /\.(?:m?js|cjs|jsx|tsx?|json|html?|css|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|eot|map|md|txt|xml|ya?ml|toml|webmanifest)$/i;

/** A server route that is commonly an AI proxy rather than a page asset. */
const AI_ENDPOINT_PATH =
  /(?:^|\/)(?:api|v1|v2|graphql|functions|\.netlify\/functions|_functions|chat|completions?|responses?|messages?|embeddings?|inference|assistants?|agents?|llms?|prompts?|copilot|rag|vector)(?:\/|$)/i;
const AI_PATH_NAME =
  /(?:^|[/_.-])(?:chat|completions?|responses?|messages?|embeddings?|inference|generate(?:content|text)?|assistants?|agents?|llms?|prompts?|copilot|rag|vector|semantic-search)(?:[/_.-]|$)/i;
/** Fields a model request or response carries, independent of a provider host. */
const AI_PAYLOAD_FIELDS =
  /"(?:model|prompt|prompts|messages|instructions|system|temperature|top_p|max_tokens|stream|choices|delta|completion|completions|embeddings?|input_tokens|output_tokens|tool_calls|function_call|content_filter|finish_reason)"\s*:/i;
const AI_STREAM_FRAME =
  /(?:^|\n)\s*data:\s*\{?[\s\S]*?(?:"choices"|"delta"|"completion"|"content"|"token"|"message")/i;
const AI_BODY_MARKER =
  /(?:openai|anthropic|generativelanguage|gemini|mistral|cohere|groq|openrouter|deepseek|perplexity|huggingface|replicate|bedrock|azure\.com|"(?:model|prompt|messages|choices|embeddings?)"\s*:)/i;
const DYNAMIC_IMPORT =
  /\b(?:import\s*\(\s*["']([^"']+)["']\s*\)|new\s+Worker\s*\(\s*["']([^"']+)["']|importScripts\s*\(\s*["']([^"']+)["'])/g;
const RELATIVE_AI_ENDPOINT =
  /(["'`])((?:\/(?:api|v1|v2|graphql|functions|_functions)\/[^"'`\s]+)|(?:(?:api|v1|v2)\/[^"'`\s]+))\1/gi;

/**
 * The catalog. `kind` is `provider` for a model API, `gateway` for a proxy that
 * hides its upstream, and `service` for a non-AI third party. A gateway call is
 * still an `assumed` entry: the host is known, the model is not.
 */
const AI_PROVIDERS = [
  {
    id: "openai",
    name: "OpenAI",
    hosts: ["api.openai.com"],
    models: [
      /\b(?:gpt-4o(?:-mini)?|gpt-4\.1(?:-mini|-nano)?|gpt-4(?:-\d{4})?(?:-turbo|-32k|-vision)?|gpt-3\.5-turbo(?:-16k)?|o[134](?:-mini|-pro|-preview)?|text-embedding-3-(?:small|large)|text-embedding-ada-002|dall-e-[23]|whisper-1|tts-1(?:-hd)?)\b/i,
    ],
  },
  {
    id: "anthropic",
    name: "Anthropic",
    hosts: ["api.anthropic.com"],
    models: [
      /\bclaude-(?:3(?:\.\d)?-(?:opus|sonnet|haiku)|sonnet-4(?:\.\d)?|opus-4(?:\.\d)?|haiku-4(?:\.\d)?)(?:-\d{8})?\b/i,
    ],
  },
  {
    id: "google-gemini",
    name: "Google Gemini",
    hosts: ["generativelanguage.googleapis.com"],
    models: [
      /\bgemini-(?:1\.5|2\.0|2\.5)-(?:pro|flash|flash-lite|flash-8b)(?:-\d{3})?\b/i,
      /\btext-embedding-004\b/i,
    ],
  },
  {
    id: "google-vertex",
    name: "Google Vertex AI",
    hosts: ["aiplatform.googleapis.com", "*.aiplatform.googleapis.com"],
    models: [
      /\bgemini-(?:1\.5|2\.0|2\.5)-(?:pro|flash|flash-lite)(?:-\d{3})?\b/i,
      /\btext-bison(?:@\d+)?\b/i,
      /\bclaude-(?:3(?:\.\d)?-(?:opus|sonnet|haiku)|sonnet-4|opus-4)(?:@\d+)?\b/i,
    ],
  },
  {
    id: "mistral",
    name: "Mistral AI",
    hosts: ["api.mistral.ai"],
    models: [
      /\b(?:mistral-(?:large|small|medium|tiny|embed)|codestral|pixtral|open-mistral|open-mixtral)[\w.-]*\b/i,
    ],
  },
  {
    id: "cohere",
    name: "Cohere",
    hosts: ["api.cohere.ai", "api.cohere.com"],
    models: [
      /\b(?:command(?:-r(?:-plus)?|-a|-light)?|embed-(?:english|multilingual)-v\d(?:\.\d)?|rerank-(?:english|multilingual)-v\d(?:\.\d)?)\b/i,
    ],
  },
  {
    id: "groq",
    name: "Groq",
    hosts: ["api.groq.com"],
    models: [
      /\b(?:llama-?3(?:\.\d)?-\d+b|mixtral-\d+x\d+b|gemma2-\d+b|whisper-large-v3(?:-turbo)?|deepseek-r1-distill-[\w.-]+)\b/i,
    ],
  },
  {
    id: "together",
    name: "Together AI",
    hosts: ["api.together.xyz", "api.together.ai"],
    models: [/\b(?:meta-llama|mistralai|Qwen|google|deepseek-ai)\/[\w.-]+\b/i],
  },
  { id: "openrouter", name: "OpenRouter", hosts: ["openrouter.ai"] },
  {
    id: "fireworks",
    name: "Fireworks AI",
    hosts: ["api.fireworks.ai"],
    models: [/accounts\/fireworks\/models\/[\w.-]+/i],
  },
  {
    id: "deepseek",
    name: "DeepSeek",
    hosts: ["api.deepseek.com"],
    models: [/\bdeepseek-(?:chat|reasoner|coder)\b/i],
  },
  {
    id: "perplexity",
    name: "Perplexity",
    hosts: ["api.perplexity.ai"],
    models: [
      /\b(?:sonar(?:-pro|-reasoning|-deep-research)?|llama-3\.1-sonar-[\w.-]+)\b/i,
    ],
  },
  {
    id: "xai",
    name: "xAI",
    hosts: ["api.x.ai"],
    models: [/\bgrok-[\w.-]+\b/i],
  },
  {
    id: "moonshot",
    name: "Moonshot AI",
    hosts: ["api.moonshot.cn"],
    models: [/\b(?:moonshot-v1-[\w-]+|kimi-[\w.-]+)\b/i],
  },
  {
    id: "minimax",
    name: "MiniMax",
    hosts: ["api.minimax.chat", "api.minimaxi.com"],
    models: [/\b(?:abab[\w.-]+|MiniMax-[\w.-]+)\b/i],
  },
  {
    id: "baichuan",
    name: "Baichuan",
    hosts: ["api.baichuan-ai.com"],
    models: [/\bBaichuan[\w.-]*\b/i],
  },
  {
    id: "01ai",
    name: "01.AI",
    hosts: ["api.01.ai"],
    models: [/\byi-(?:large|medium|lightning|vision)[\w.-]*\b/i],
  },
  {
    id: "dashscope",
    name: "Alibaba DashScope",
    hosts: ["dashscope.aliyuncs.com"],
    models: [/\bqwen[\w.-]*\b/i],
  },
  {
    id: "volcengine-ark",
    name: "ByteDance Ark",
    hosts: ["ark.cn-beijing.volces.com"],
    models: [/\bdoubao[\w.-]*\b/i],
  },
  {
    id: "tencent-hunyuan",
    name: "Tencent Hunyuan",
    hosts: ["hunyuan.tencentcloudapi.com"],
    models: [/\bhunyuan[\w.-]*\b/i],
  },
  {
    id: "baidu-qianfan",
    name: "Baidu Qianfan",
    hosts: ["qianfan.baidubce.com"],
    models: [/\bernies?[\w.-]*\b/i],
  },
  {
    id: "azure-openai",
    name: "Azure OpenAI",
    hosts: ["*.openai.azure.com"],
    models: [
      /\b(?:gpt-4o(?:-mini)?|gpt-4\.1(?:-mini|-nano)?|gpt-4(?:-\d{4})?(?:-turbo|-32k)?|gpt-35-turbo|o[134](?:-mini|-pro)?|text-embedding-3-(?:small|large))\b/i,
    ],
  },
  {
    id: "aws-bedrock",
    name: "AWS Bedrock",
    hosts: ["bedrock-runtime.*.amazonaws.com", "bedrock.*.amazonaws.com"],
    models: [
      /\b(?:anthropic\.claude|amazon\.titan|meta\.llama|mistral\.|cohere\.|ai21\.)[\w.:-]*\b/i,
    ],
  },
  {
    id: "huggingface",
    name: "Hugging Face",
    hosts: ["api-inference.huggingface.co", "router.huggingface.co"],
  },
  { id: "replicate", name: "Replicate", hosts: ["api.replicate.com"] },
  {
    id: "stability",
    name: "Stability AI",
    hosts: ["api.stability.ai"],
    models: [/\b(?:stable-diffusion[\w.-]*|sdxl[\w.-]*|sd3[\w.-]*)\b/i],
  },
  {
    id: "elevenlabs",
    name: "ElevenLabs",
    hosts: ["api.elevenlabs.io"],
    models: [
      /\beleven_(?:multilingual_v2|turbo_v2(?:_5)?|flash_v2(?:_5)?|[\w-]+)\b/i,
    ],
  },
  {
    id: "deepgram",
    name: "Deepgram",
    hosts: ["api.deepgram.com"],
    models: [/\b(?:nova-[23](?:-[\w-]+)?|aura-2?-[\w-]+|whisper-[\w-]+)\b/i],
  },
  { id: "assemblyai", name: "AssemblyAI", hosts: ["api.assemblyai.com"] },
  { id: "speechmatics", name: "Speechmatics", hosts: ["api.speechmatics.com"] },
  { id: "revai", name: "Rev AI", hosts: ["api.rev.ai"] },
  { id: "vapi", name: "Vapi", hosts: ["api.vapi.ai"] },
  { id: "retell", name: "Retell AI", hosts: ["api.retellai.com"] },
  { id: "bland", name: "Bland AI", hosts: ["api.bland.ai"] },
  {
    id: "sarvam",
    name: "Sarvam AI",
    hosts: ["api.sarvam.ai"],
    models: [/\bsarvam-[\w.-]+\b/i],
  },
  {
    id: "ai21",
    name: "AI21 Labs",
    hosts: ["api.ai21.com"],
    models: [/\bjamba[\w.-]*\b/i],
  },
  {
    id: "jina",
    name: "Jina AI",
    hosts: ["api.jina.ai"],
    models: [/\bjina-(?:embeddings|reranker|clip)-[\w.-]+\b/i],
  },
  {
    id: "voyage",
    name: "Voyage AI",
    hosts: ["api.voyageai.com"],
    models: [/\bvoyage-[\w.-]+\b/i],
  },
  {
    id: "mixedbread",
    name: "Mixedbread",
    hosts: ["api.mixedbread.ai"],
    models: [/\bmxbai-[\w.-]+\b/i],
  },
  { id: "pinecone", name: "Pinecone", hosts: ["*.pinecone.io"] },
  {
    id: "weaviate",
    name: "Weaviate",
    hosts: ["*.weaviate.io", "*.weaviate.cloud"],
  },
  {
    id: "qdrant",
    name: "Qdrant",
    hosts: ["*.qdrant.tech", "*.cloud.qdrant.io"],
  },
  { id: "chroma", name: "Chroma", hosts: ["*.trychroma.com"] },
  { id: "llamaindex", name: "LlamaIndex", hosts: ["api.llamaindex.ai"] },
  {
    id: "cloudflare-ai-gateway",
    name: "Cloudflare AI Gateway",
    hosts: ["gateway.ai.cloudflare.com"],
  },
  { id: "portkey", name: "Portkey", hosts: ["api.portkey.ai"] },
  {
    id: "helicone",
    name: "Helicone",
    hosts: ["api.helicone.ai", "oai.helicone.ai"],
  },
  {
    id: "langsmith",
    name: "LangSmith",
    hosts: ["api.smith.langchain.com"],
  },
].map((provider) => ({ ...provider, kind: "provider" }));

// A gateway is a known host whose target model is not observable from the host.
const GATEWAYS = new Set([
  "cloudflare-ai-gateway",
  "portkey",
  "helicone",
  "langsmith",
  "llamaindex",
]);

const SERVICE_PROVIDERS = [
  { id: "github", name: "GitHub", hosts: ["api.github.com"] },
  { id: "stripe", name: "Stripe", hosts: ["api.stripe.com"] },
  { id: "cloudflare", name: "Cloudflare", hosts: ["api.cloudflare.com"] },
  { id: "vercel", name: "Vercel", hosts: ["api.vercel.com"] },
  { id: "netlify", name: "Netlify", hosts: ["api.netlify.com"] },
  { id: "sentry", name: "Sentry", hosts: ["sentry.io", "*.ingest.sentry.io"] },
  {
    id: "segment",
    name: "Segment",
    hosts: ["api.segment.io", "cdn.segment.com"],
  },
  {
    id: "mixpanel",
    name: "Mixpanel",
    hosts: ["api.mixpanel.com", "cdn.mxpnl.com"],
  },
  {
    id: "amplitude",
    name: "Amplitude",
    hosts: ["api.amplitude.com", "api2.amplitude.com"],
  },
  {
    id: "posthog",
    name: "PostHog",
    hosts: ["app.posthog.com", "us.i.posthog.com", "eu.i.posthog.com"],
  },
  {
    id: "intercom",
    name: "Intercom",
    hosts: ["api.intercom.io", "widget.intercom.io"],
  },
  {
    id: "hubspot",
    name: "HubSpot",
    hosts: ["api.hubapi.com", "api.hubspot.com"],
  },
  { id: "sendgrid", name: "SendGrid", hosts: ["api.sendgrid.com"] },
  { id: "mailgun", name: "Mailgun", hosts: ["api.mailgun.net"] },
  { id: "resend", name: "Resend", hosts: ["api.resend.com"] },
  { id: "twilio", name: "Twilio", hosts: ["api.twilio.com"] },
  { id: "supabase", name: "Supabase", hosts: ["*.supabase.co"] },
  {
    id: "firebase",
    name: "Firebase",
    hosts: [
      "firestore.googleapis.com",
      "identitytoolkit.googleapis.com",
      "*.firebaseio.com",
    ],
  },
  {
    id: "google-analytics",
    name: "Google Analytics",
    hosts: [
      "*.google-analytics.com",
      "*.googletagmanager.com",
      "analytics.google.com",
    ],
  },
  {
    id: "facebook",
    name: "Meta",
    hosts: ["connect.facebook.net", "graph.facebook.com"],
  },
  { id: "telegram", name: "Telegram", hosts: ["api.telegram.org"] },
  { id: "discord", name: "Discord", hosts: ["discord.com", "discordapp.com"] },
  { id: "slack", name: "Slack", hosts: ["slack.com"] },
  { id: "notion", name: "Notion", hosts: ["api.notion.com"] },
  { id: "linear", name: "Linear", hosts: ["api.linear.app"] },
  { id: "airtable", name: "Airtable", hosts: ["api.airtable.com"] },
  {
    id: "google-fonts",
    name: "Google Fonts",
    hosts: ["fonts.googleapis.com", "fonts.gstatic.com"],
  },
  { id: "jsdelivr", name: "jsDelivr", hosts: ["cdn.jsdelivr.net"] },
  { id: "unpkg", name: "unpkg", hosts: ["unpkg.com"] },
  { id: "esm", name: "esm.sh", hosts: ["esm.sh"] },
  { id: "cdnjs", name: "cdnjs", hosts: ["cdnjs.cloudflare.com"] },
  {
    id: "cloudinary",
    name: "Cloudinary",
    hosts: ["res.cloudinary.com", "api.cloudinary.com"],
  },
  { id: "imgix", name: "imgix", hosts: ["*.imgix.net"] },
  {
    id: "mapbox",
    name: "Mapbox",
    hosts: ["api.mapbox.com", "events.mapbox.com"],
  },
  {
    id: "algolia",
    name: "Algolia",
    hosts: ["*.algolia.net", "*.algolianet.com"],
  },
  {
    id: "contentful",
    name: "Contentful",
    hosts: ["cdn.contentful.com", "api.contentful.com"],
  },
  { id: "sanity", name: "Sanity", hosts: ["*.api.sanity.io", "*.sanity.io"] },
  {
    id: "shopify",
    name: "Shopify",
    hosts: ["*.myshopify.com", "api.shopify.com"],
  },
  {
    id: "paypal",
    name: "PayPal",
    hosts: ["api-m.paypal.com", "api.paypal.com"],
  },
  { id: "auth0", name: "Auth0", hosts: ["*.auth0.com"] },
  { id: "okta", name: "Okta", hosts: ["*.okta.com"] },
  {
    id: "clerk",
    name: "Clerk",
    hosts: ["api.clerk.com", "*.clerk.accounts.dev"],
  },
  {
    id: "launchdarkly",
    name: "LaunchDarkly",
    hosts: ["app.launchdarkly.com", "sdk.launchdarkly.com"],
  },
  {
    id: "datadog",
    name: "Datadog",
    hosts: ["*.datadoghq.com", "*.datadoghq.eu"],
  },
  {
    id: "newrelic",
    name: "New Relic",
    hosts: ["*.newrelic.com", "*.nr-data.net"],
  },
  { id: "rollbar", name: "Rollbar", hosts: ["api.rollbar.com"] },
  {
    id: "bugsnag",
    name: "Bugsnag",
    hosts: ["*.bugsnag.com", "notify.bugsnag.com"],
  },
  { id: "honeycomb", name: "Honeycomb", hosts: ["api.honeycomb.io"] },
  { id: "grafana", name: "Grafana", hosts: ["*.grafana.net"] },
  { id: "elastic", name: "Elastic", hosts: ["*.elastic-cloud.com"] },
  {
    id: "openstreetmap",
    name: "OpenStreetMap",
    hosts: ["api.openstreetmap.org", "nominatim.openstreetmap.org"],
  },
  {
    id: "ipapi",
    name: "IP-API",
    hosts: ["ipapi.co", "ip-api.com", "ipinfo.io"],
  },
  {
    id: "hcaptcha",
    name: "hCaptcha",
    hosts: ["api.hcaptcha.com", "hcaptcha.com"],
  },
  {
    id: "turnstile",
    name: "Cloudflare Turnstile",
    hosts: ["challenges.cloudflare.com"],
  },
].map((provider) => ({ ...provider, kind: "service" }));

const PROVIDERS = [...AI_PROVIDERS, ...SERVICE_PROVIDERS];
const PROVIDER_BY_ID = new Map(
  PROVIDERS.map((provider) => [provider.id, provider]),
);

function escapeHostPattern(pattern) {
  return pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^.]+");
}

const HOST_MATCHERS = PROVIDERS.flatMap((provider) =>
  provider.hosts.map((pattern) => ({
    provider,
    pattern: new RegExp(`^${escapeHostPattern(pattern)}$`, "i"),
  })),
);

function isAi(provider) {
  return provider.kind !== "service";
}

function isGateway(provider) {
  return GATEWAYS.has(provider.id);
}

function unique(values) {
  return [
    ...new Set(values.filter((value) => typeof value === "string" && value)),
  ];
}

function compareStrings(left, right) {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

/** The host of an absolute or relative URL, lower-cased, without a port. */
export function hostOf(url, base) {
  if (typeof url !== "string" || !url.trim()) return null;
  try {
    const parsed = new URL(url, base || undefined);
    if (!/^https?:$/.test(parsed.protocol)) return null;
    return parsed.hostname.toLowerCase().replace(/\.$/, "");
  } catch {
    return null;
  }
}

/** The catalog entry for a host, or `null`; wildcards support one label. */
export function providerForHost(host) {
  if (typeof host !== "string" || !host) return null;
  const normal = host.toLowerCase().replace(/\.$/, "");
  for (const matcher of HOST_MATCHERS) {
    if (matcher.pattern.test(normal)) return matcher.provider;
  }
  return null;
}

/** Provider id for a model string, or `null` when no provider pattern matches. */
export function providerForModel(model) {
  if (typeof model !== "string" || !model) return null;
  for (const provider of AI_PROVIDERS) {
    if ((provider.models || []).some((pattern) => pattern.test(model))) {
      return provider.id;
    }
  }
  return null;
}

function normaliseModel(value) {
  let model = String(value || "").trim();
  if (!model) return null;
  model = model.replace(/^["'`]|["'`]$/g, "").trim();
  if (!model || model.length > 160) return null;
  if (/^models\//i.test(model)) model = model.slice("models/".length);
  return model;
}

function stringsOf(text) {
  const strings = [];
  for (const match of text.matchAll(quotedPattern)) {
    const value = match[2];
    if (value && value.length <= 240) strings.push(value);
  }
  for (const match of text.matchAll(modelAssignmentPattern)) {
    if (match[1]) strings.push(match[1]);
  }
  return strings;
}

/**
 * Model names in a text, each with the provider its pattern names.
 *
 * Only quoted strings and `model:` assignments are inspected, so prose such as
 * "our model is the user" does not become a claim. A `model:` value without a
 * known pattern stays unassigned (`provider: null`) and becomes an assumed gap.
 */
export function modelsInText(text) {
  if (typeof text !== "string" || !text) return [];
  const found = new Map();
  const add = (model, provider) => {
    const normal = normaliseModel(model);
    if (!normal) return;
    const key = `${provider || "?"}:${normal}`;
    if (!found.has(key)) found.set(key, { model: normal, provider });
  };
  for (const value of stringsOf(text)) {
    for (const provider of AI_PROVIDERS) {
      for (const pattern of provider.models || []) {
        const match = value.match(pattern);
        if (match) {
          // Resolve the provider from the model itself: several catalogs share
          // model families (Azure OpenAI and Vertex host OpenAI/Anthropic
          // models), and the first, most specific catalog wins. A host in the
          // same file can still bind the call to Vertex or Azure.
          add(match[0], providerForModel(match[0]) || provider.id);
        }
      }
    }
  }
  for (const match of text.matchAll(modelAssignmentPattern)) {
    const model = normaliseModel(match[1]);
    if (!model) continue;
    const provider = providerForModel(model);
    add(model, provider);
  }
  return [...found.values()].sort((left, right) =>
    compareStrings(
      `${left.provider || ""}:${left.model}`,
      `${right.provider || ""}:${right.model}`,
    ),
  );
}

function lineAt(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i += 1) {
    if (text[i] === "\n") line += 1;
  }
  return line;
}

function lineText(text, line) {
  const lines = text.split(/\r?\n/);
  return (lines[line - 1] || "").trim().slice(0, 240);
}

function sameFile(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  if (left === right) return true;
  return left.endsWith(`/${right}`) || right.endsWith(`/${left}`);
}

function functionAt(functions, file, line) {
  let best = null;
  for (const fn of functions) {
    if (!fn || typeof fn.name !== "string" || !fn.name) continue;
    if (!sameFile(fn.file, file)) continue;
    const start = Number(fn.line);
    if (!Number.isFinite(start) || start > line) continue;
    if (!best || start > Number(best.line)) best = fn;
  }
  return best?.name ?? null;
}

function hostLike(value) {
  if (typeof value !== "string") return null;
  const normal = value.trim().toLowerCase().replace(/\.$/, "");
  if (normal.length < 4 || normal.length > 253) return null;
  if (normal.includes(" ") || normal.includes("/") || normal.includes(":")) {
    return null;
  }
  if (fileLikePattern.test(normal)) return null;
  const parts = normal.split(".");
  if (parts.length < 2) return null;
  if (!TLDs.has(parts.at(-1))) return null;
  if (
    parts.some(
      (part) => !part || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(part),
    )
  ) {
    return null;
  }
  return normal;
}

function isIgnoredHost(host) {
  return !host || IGNORED_HOSTS.has(host);
}

function nearNetworkContext(text, index) {
  const line = lineAt(text, index);
  const lines = text.split(/\r?\n/);
  const from = Math.max(1, line - 2);
  const to = Math.min(lines.length, line + 2);
  return networkContextPattern.test(lines.slice(from - 1, to).join("\n"));
}

function byteLength(text) {
  return Buffer.byteLength(String(text || ""), "utf8");
}

function digest(text) {
  return createHash("sha256")
    .update(String(text || ""), "utf8")
    .digest("hex");
}

/** The text of a captured body value, independent of the producer's wrapper. */
function capturedBodyText(body) {
  if (typeof body === "string") return body;
  if (!body || typeof body !== "object") return null;
  for (const key of ["text", "value", "data", "content", "body"]) {
    if (typeof body[key] === "string") return body[key];
  }
  return null;
}

function captureEventUrl(event) {
  if (typeof event?.url === "string") return event.url;
  if (typeof event?.url?.url === "string") return event.url.url;
  return null;
}

function payloadExcerpt(value, max = 240) {
  if (typeof value !== "string" || !value) return null;
  return value.replace(/\s+/g, " ").trim().slice(0, max) || null;
}

/**
 * Signals that make a same-origin request, response body, stream frame or
 * worker reference an AI candidate. The function is deliberately conservative
 * for page routes: an ordinary HTML page that merely discusses AI does not
 * become a provider call, while a request or body carrying an AI shape does.
 */
export function aiSignals({
  url,
  method = "GET",
  requestBody,
  responseBody,
  contentType = "",
  text,
  kind = "request",
} = {}) {
  const signals = [];
  const pathname = (() => {
    try {
      return new URL(String(url || ""), "https://target.invalid").pathname;
    } catch {
      return String(url || "");
    }
  })();
  const bodies = [requestBody, responseBody, text].filter(
    (value) => typeof value === "string" && value,
  );
  // A page body may contain the word "model" or a navigation label such as
  // "Command" without being an AI payload. Wire bodies only contribute shape
  // signals when they are machine-readable (JSON/SSE) or the path is an AI
  // endpoint; static source text is scanned as-is by the source loop.
  const machineShape = (body, endpoint) =>
    endpoint ||
    /^\s*[[{]/.test(body) ||
    /(?:^|\n)\s*data:\s*[{[\[]/.test(body) ||
    /^\s*(?:event|id):\s/m.test(body);
  if (
    AI_PATH_NAME.test(pathname) &&
    (AI_ENDPOINT_PATH.test(pathname) ||
      /^(?:POST|PUT|PATCH|DELETE)$/i.test(String(method)) ||
      /json/i.test(contentType))
  ) {
    signals.push("endpoint-name");
  }
  const endpoint = AI_ENDPOINT_PATH.test(pathname);
  for (const body of bodies) {
    const fromText = body === text;
    if (!fromText && !machineShape(body, endpoint)) continue;
    if (AI_PAYLOAD_FIELDS.test(body)) signals.push("ai-payload-fields");
    if (AI_STREAM_FRAME.test(body)) signals.push("ai-stream-frame");
    if (AI_BODY_MARKER.test(body)) signals.push("ai-provider-marker");
    if (modelsInText(body).length > 0) signals.push("model-identifier");
  }
  if (
    /text\/event-stream/i.test(contentType) &&
    bodies.some(
      (body) => AI_STREAM_FRAME.test(body) || AI_PAYLOAD_FIELDS.test(body),
    )
  ) {
    signals.push("event-stream");
  }
  if (kind === "websocket" && bodies.length > 0) {
    const body = bodies.join("\n");
    if (
      AI_PAYLOAD_FIELDS.test(body) ||
      AI_STREAM_FRAME.test(body) ||
      AI_BODY_MARKER.test(body)
    ) {
      signals.push("websocket-frame");
    }
  }
  if (
    (kind === "worker" || kind === "dynamic-import") &&
    AI_PATH_NAME.test(pathname)
  ) {
    signals.push("ai-asset-name");
  }
  return unique(signals);
}

/**
 * All source texts in a tree, package-relative and bounded.
 *
 * Binary and oversized files are counted as skipped, not silently dropped; the
 * caller can report the count. `node_modules`, VCS and build directories are
 * not part of the target's authored source.
 */
export async function sourceTexts(
  root,
  {
    prefix = "source",
    kind = "source",
    maxFiles = 2000,
    maxBytes = 20 * 1024 * 1024,
    maxFileBytes = 2 * 1024 * 1024,
  } = {},
) {
  const items = [];
  let bytes = 0;
  let filesSkipped = 0;
  const walk = async (directory, relative) => {
    let entries;
    try {
      entries = await readdir(directory, { withFileTypes: true });
    } catch {
      filesSkipped += 1;
      return;
    }
    entries.sort((left, right) => compareStrings(left.name, right.name));
    for (const entry of entries) {
      if (items.length >= maxFiles || bytes >= maxBytes) {
        filesSkipped += 1;
        continue;
      }
      const absolute = join(directory, entry.name);
      const next = relative ? `${relative}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name)) continue;
        await walk(absolute, next);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!TEXT_EXTENSIONS.has(extname(entry.name).toLowerCase())) continue;
      let buffer;
      try {
        buffer = await readFile(absolute);
      } catch {
        filesSkipped += 1;
        continue;
      }
      if (buffer.length > maxFileBytes || buffer.includes(0)) {
        filesSkipped += 1;
        continue;
      }
      const text = buffer.toString("utf8");
      if (text.includes("\uFFFD")) {
        filesSkipped += 1;
        continue;
      }
      items.push({
        path: `${prefix}/${next}`,
        kind,
        text,
        bytes: buffer.length,
      });
      bytes += buffer.length;
    }
  };
  await walk(root, "");
  return { items, files_skipped: filesSkipped, bytes };
}

/** Inline `<script>` bodies of the captured DOM, as scan sources. */
export function inlineScripts(dom, { max = 100 } = {}) {
  if (typeof dom !== "string" || !dom) return [];
  const items = [];
  const pattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  for (const match of dom.matchAll(pattern)) {
    if (items.length >= max) break;
    if (/\bsrc\s*=/i.test(match[1])) continue;
    const text = match[2].trim();
    if (!text) continue;
    items.push({
      path: `surface/dom.html#inline-script-${items.length + 1}`,
      kind: "inline",
      text,
    });
  }
  return items;
}

/** Script bodies embedded in the capture (some exporters do not ship a tree). */
export function captureScripts(capture, { max = 200 } = {}) {
  const items = [];
  const seen = new Set();
  const push = (text, path, kind) => {
    const key = digest(text);
    if (!text || seen.has(key)) return;
    seen.add(key);
    items.push({ path, kind, text });
  };
  const walk = (value, path) => {
    if (items.length >= max) return;
    if (Array.isArray(value)) {
      value.forEach((item, index) => walk(item, `${path}/${index}`));
      return;
    }
    if (!value || typeof value !== "object") return;
    for (const [key, item] of Object.entries(value)) {
      const next = `${path}/${key}`;
      if (
        typeof item === "string" &&
        /^(body|content|source|text)$/i.test(key)
      ) {
        const text = item.trim();
        if (!text) continue;
        // A captured DOM is markup, not a script. Extract its real inline
        // <script> bodies; treating the whole document as code would turn
        // every article link into a service call.
        if (/<\s*(?:!doctype|html|head|body|script|style)\b/i.test(text)) {
          for (const [index, script] of inlineScripts(text).entries()) {
            push(
              script.text,
              `evidence/web-capture.json#${next}#inline-script-${index + 1}`,
              "inline",
            );
          }
          continue;
        }
        if (/(?:function|=>|var |let |const |class )/.test(text)) {
          push(text, `evidence/web-capture.json#${next}`, "capture");
        }
        continue;
      }
      walk(item, next);
    }
  };
  walk(capture, "");
  return items;
}

/**
 * Builds the typed AI/service inventory.
 *
 * `sources` entries are `{path, text, kind, url?}`; `functions` are
 * `{name, file, line}` from either source analyser. `outbound` entries come from
 * `evidence/source-analysis.json` and carry the exact `file`/`line` of a fetch.
 */
export function serviceInventory({
  targetUrl,
  capture,
  requests = [],
  sources = [],
  functions = [],
  outbound = [],
  coverage = {},
}) {
  const targetHost = hostOf(targetUrl);
  const calls = [];
  const seen = new Map();
  const providers = new Map();
  const unknowns = new Map();
  const sourceMeta = [];
  const sourceByPath = new Map();
  const sourceDigests = new Set();

  // Wire content is the primary denominator for invisible same-origin AI
  // traffic: a proxy response, an SSE chunk and a WebSocket frame are only in
  // the event journal, not in the request index. Build the transaction view
  // once and use its exact event pointer for every derived call.
  const wire = new Map();
  const wireFrames = [];
  const workerSources = [];
  const events = Array.isArray(capture?.events?.items)
    ? capture.events.items
    : [];
  events.forEach((event, index) => {
    if (!event || typeof event !== "object") return;
    const pointer = `/events/items/${index}`;
    const kind = String(event.kind || "");
    if (
      kind === "websocket-frame-sent" ||
      kind === "websocket-frame-received"
    ) {
      wireFrames.push({
        pointer,
        url: captureEventUrl(event),
        direction: kind.endsWith("sent") ? "sent" : "received",
        body:
          capturedBodyText(event.payload_text) ||
          capturedBodyText(event.payload) ||
          null,
      });
      return;
    }
    if (kind === "worker-created") {
      const url = captureEventUrl(event);
      if (url) workerSources.push({ pointer, url });
      return;
    }
    if (!event.transaction_id) return;
    let entry = wire.get(event.transaction_id);
    if (!entry) {
      entry = {
        method: null,
        url: null,
        pointer,
        resource_type: null,
        request_body: null,
        response_body: null,
        response_headers: {},
        status: null,
      };
      wire.set(event.transaction_id, entry);
    }
    if (kind === "request") {
      entry.method = event.method || entry.method;
      entry.url = captureEventUrl(event) || entry.url;
      entry.resource_type = event.resource_type || entry.resource_type;
      entry.request_body = capturedBodyText(event.body) || entry.request_body;
    } else if (kind === "response") {
      entry.status = Number.isInteger(event.status)
        ? event.status
        : entry.status;
      entry.url = captureEventUrl(event) || entry.url;
      entry.resource_type = event.resource_type || entry.resource_type;
      entry.response_body = capturedBodyText(event.body) || entry.response_body;
      if (event.headers && typeof event.headers === "object") {
        entry.response_headers = event.headers;
      }
    } else if (kind === "network-content") {
      if (event.phase === "request") {
        entry.request_body = capturedBodyText(event.body) || entry.request_body;
      } else if (event.phase === "response") {
        entry.response_body =
          capturedBodyText(event.body) || entry.response_body;
      }
    }
  });

  for (const source of sources) {
    if (!source || typeof source.text !== "string" || !source.path) continue;
    const hash = digest(source.text);
    if (sourceDigests.has(hash)) continue;
    sourceDigests.add(hash);
    const meta = {
      path: source.path,
      kind: source.kind || "source",
      ...(source.url ? { url: source.url } : {}),
      bytes: Number.isInteger(source.bytes)
        ? source.bytes
        : byteLength(source.text),
      sha256: hash,
    };
    sourceMeta.push(meta);
    sourceByPath.set(source.path, source);
  }
  sourceMeta.sort((left, right) => compareStrings(left.path, right.path));

  const ensureProvider = (catalog) => {
    let entry = providers.get(catalog.id);
    if (!entry) {
      entry = {
        id: catalog.id,
        name: catalog.name,
        kind: isGateway(catalog) ? "gateway" : catalog.kind,
        hosts: [...(catalog.hosts || [])],
        models: [],
        calls: [],
        observed: false,
        static: false,
      };
      providers.set(catalog.id, entry);
    }
    return entry;
  };

  const ensureUnknown = (call) => {
    const key = call.host ? `host:${call.host}` : `model:${call.model}`;
    let entry = unknowns.get(key);
    if (!entry) {
      entry = {
        host: call.host || null,
        ...(call.model ? { model: call.model } : {}),
        ...(call.provider
          ? { provider: call.provider, provider_name: call.provider_name }
          : {}),
        why: call.host
          ? "Der Host ist keinem bekannten Anbieter oder Dienst zugeordnet."
          : "Die Modellkennung ist keinem Anbieter zugeordnet.",
        assumption:
          "Antwortinhalt, Quelltext und Anbieter-Dokumentation prüfen und den Host beziehungsweise das Modell im Inventar nachtragen.",
        calls: [],
      };
      unknowns.set(key, entry);
    }
    entry.calls.push(call);
    return entry;
  };

  const addCall = (input) => {
    const host = input.host ? String(input.host).toLowerCase() : null;
    const catalog = host
      ? providerForHost(host)
      : input.providerId
        ? PROVIDER_BY_ID.get(input.providerId)
        : null;
    const provider = catalog || null;
    const providerId = provider?.id ?? null;
    const key =
      input.kind === "network"
        ? `network:${input.method || "GET"}:${input.url}`
        : `${input.kind}:${host || ""}:${input.file || ""}:${input.line || 0}:${providerId || input.model || ""}`;
    const existing = seen.get(key);
    if (existing) {
      existing.count += 1;
      existing.models = unique([...existing.models, ...(input.models || [])]);
      existing.capture_pointers ??= [];
      if (
        input.capture_pointer &&
        !existing.capture_pointers.includes(input.capture_pointer)
      )
        existing.capture_pointers.push(input.capture_pointer);
      return existing;
    }
    const assumed = input.assumed === true || !provider || isGateway(provider);
    const call = {
      kind: input.kind,
      host,
      provider: providerId,
      provider_name: provider?.name ?? null,
      ai: provider ? isAi(provider) : true,
      assumed,
      models: unique(input.models || []),
      count: 1,
      ...(input.method ? { method: input.method } : {}),
      ...(input.url ? { url: input.url } : {}),
      ...(input.status !== undefined && input.status !== null
        ? { status: input.status }
        : {}),
      ...(input.resource_type ? { resource_type: input.resource_type } : {}),
      ...(input.file ? { file: input.file } : {}),
      ...(input.line ? { line: input.line } : {}),
      ...(input.function_name ? { function: input.function_name } : {}),
      ...(input.snippet ? { snippet: input.snippet } : {}),
      ...(input.confidence ? { confidence: input.confidence } : {}),
      ...(input.capture_pointer
        ? { capture_pointers: [input.capture_pointer] }
        : {}),
      ...(input.model ? { model: input.model } : {}),
      ...(input.same_origin ? { same_origin: true } : {}),
      ...(input.ai_signals ? { ai_signals: [...input.ai_signals] } : {}),
      ...(input.direction ? { direction: input.direction } : {}),
      ...(input.request_excerpt
        ? { request_excerpt: input.request_excerpt }
        : {}),
      ...(input.response_excerpt
        ? { response_excerpt: input.response_excerpt }
        : {}),
    };
    calls.push(call);
    seen.set(key, call);
    if (provider) {
      const entry = ensureProvider(provider);
      entry.calls.push(call);
      entry.models = unique([...entry.models, ...call.models]);
      if (input.kind === "network" || input.kind === "outbound")
        entry.observed = true;
      else entry.static = true;
    }
    if (assumed) {
      const unknown = ensureUnknown(call);
      if (provider && isGateway(provider)) {
        unknown.why =
          "Der Host ist ein bekanntes KI-Gateway; der Zielprovider und das Modell sind aus dem beobachteten Verkehr nicht ableitbar.";
      }
    }
    return call;
  };

  const responseModels = new Map();
  for (const source of sources) {
    if (!source || source.kind !== "response" || !source.url) continue;
    const models = modelsInText(source.text).map((item) => item.model);
    if (models.length > 0) responseModels.set(source.url, unique(models));
  }
  for (const entry of wire.values()) {
    if (!entry.url || !entry.response_body) continue;
    const models = modelsInText(entry.response_body).map((item) => item.model);
    if (models.length > 0) {
      responseModels.set(
        entry.url,
        unique([...(responseModels.get(entry.url) || []), ...models]),
      );
    }
  }

  for (const request of requests) {
    if (!request) continue;
    const raw = request.url || request.path;
    const absolute = (() => {
      try {
        return new URL(raw, targetUrl || undefined).href;
      } catch {
        return null;
      }
    })();
    if (!absolute) continue;
    const host = hostOf(absolute);
    if (isIgnoredHost(host)) continue;
    const sameOrigin = Boolean(targetHost && host === targetHost);
    const signals = aiSignals({
      url: absolute,
      method: request.method,
      requestBody: request.request_body,
      responseBody: request.response_body,
      contentType:
        request.response_headers?.["content-type"] ||
        request.request_headers?.["content-type"] ||
        "",
    });
    if (sameOrigin && signals.length === 0) continue;
    addCall({
      kind: "network",
      method: request.method || "GET",
      url: absolute,
      host,
      status: request.status ?? null,
      resource_type: request.resource_type || null,
      capture_pointer: request.capture_pointer || null,
      models: responseModels.get(absolute) || [],
      ...(sameOrigin
        ? {
            assumed: true,
            same_origin: true,
            ai_signals: signals,
            request_excerpt: payloadExcerpt(request.request_body),
            response_excerpt: payloadExcerpt(request.response_body),
          }
        : {}),
    });
  }

  // Transactions that only exist as events still carry bodies. This is what
  // catches `/api/chat` when the request index omitted its payload or when the
  // body is an SSE stream rather than JSON.
  for (const entry of wire.values()) {
    if (!entry.url) continue;
    const absolute = (() => {
      try {
        return new URL(entry.url, targetUrl || undefined).href;
      } catch {
        return null;
      }
    })();
    if (!absolute) continue;
    const host = hostOf(absolute);
    if (isIgnoredHost(host)) continue;
    const sameOrigin = Boolean(targetHost && host === targetHost);
    const signals = aiSignals({
      url: absolute,
      method: entry.method,
      requestBody: entry.request_body,
      responseBody: entry.response_body,
      contentType: entry.response_headers?.["content-type"] || "",
    });
    if (sameOrigin && signals.length === 0) continue;
    const models = responseModels.get(absolute) || [];
    const modelProvider = models
      .map((model) => providerForModel(model))
      .find(Boolean);
    addCall({
      kind: "network",
      method: entry.method || "GET",
      url: absolute,
      host,
      status: entry.status,
      resource_type: entry.resource_type || null,
      capture_pointer: entry.pointer,
      models,
      ...(sameOrigin
        ? {
            providerId: modelProvider || null,
            assumed: true,
            same_origin: true,
            ai_signals: signals,
            request_excerpt: payloadExcerpt(entry.request_body),
            response_excerpt: payloadExcerpt(entry.response_body),
          }
        : {}),
    });
  }

  for (const frame of wireFrames) {
    const signals = aiSignals({
      url: frame.url,
      text: frame.body,
      kind: "websocket",
    });
    if (signals.length === 0) continue;
    const host = hostOf(frame.url);
    const models = modelsInText(frame.body || "").map((item) => item.model);
    addCall({
      kind: "websocket",
      method: "WS",
      url: frame.url,
      host,
      models,
      providerId:
        models.map((model) => providerForModel(model)).find(Boolean) || null,
      capture_pointer: frame.pointer,
      assumed: true,
      ai_signals: signals,
      ...(frame.direction ? { direction: frame.direction } : {}),
      request_excerpt: payloadExcerpt(frame.body),
    });
  }

  for (const worker of workerSources) {
    const signals = aiSignals({ url: worker.url, kind: "worker" });
    if (signals.length === 0) continue;
    addCall({
      kind: "worker",
      method: "GET",
      url: worker.url,
      host: hostOf(worker.url),
      capture_pointer: worker.pointer,
      assumed: true,
      ai_signals: signals,
    });
  }

  for (const item of outbound) {
    if (!item) continue;
    const raw = item.url;
    const absolute = (() => {
      try {
        return new URL(raw, targetUrl || undefined).href;
      } catch {
        return null;
      }
    })();
    if (!absolute) continue;
    const host = hostOf(absolute);
    if (isIgnoredHost(host) || (targetHost && host === targetHost)) continue;
    const provider = providerForHost(host);
    const file = item.file || null;
    const line = Number.isInteger(item.line) ? item.line : null;
    const source = file
      ? sourceByPath.get(file) ||
        [...sourceByPath.values()].find((entry) => sameFile(entry.path, file))
      : null;
    const models = source
      ? modelsInText(source.text)
          .filter((model) => !model.provider || model.provider === provider?.id)
          .map((model) => model.model)
      : [];
    addCall({
      kind: "outbound",
      method: item.method || "GET",
      url: absolute,
      host,
      file,
      line,
      function_name: file && line ? functionAt(functions, file, line) : null,
      snippet: source && line ? lineText(source.text, line) : null,
      confidence: "static-call",
      models,
    });
  }

  for (const source of sourceByPath.values()) {
    if (source.kind === "response") continue;
    const fileModels = modelsInText(source.text);
    const hits = new Map();
    const consider = (host, index) => {
      const normal = hostLike(host);
      if (!normal || isIgnoredHost(normal)) return;
      const provider = providerForHost(normal);
      const context = nearNetworkContext(source.text, index);
      if (targetHost && normal === targetHost) {
        const signals = aiSignals({
          url: `${normal}${source.text.slice(index, index + 240)}`,
          text: source.text.slice(Math.max(0, index - 400), index + 400),
        });
        if (signals.length === 0) return;
        const line = lineAt(source.text, index);
        const key = `${normal}:${line}:same-origin`;
        if (!hits.has(key)) {
          hits.set(key, {
            host: normal,
            line,
            provider: null,
            context: true,
            signals,
          });
        }
        return;
      }
      if (!provider && !context) return;
      if (provider?.kind === "service" && !context) return;
      const line = lineAt(source.text, index);
      const key = `${normal}:${line}:${provider?.id || ""}`;
      if (hits.has(key)) return;
      hits.set(key, {
        host: normal,
        line,
        provider,
        context,
        signals: [],
      });
    };
    for (const match of source.text.matchAll(urlPattern)) {
      const host = hostOf(match[0]);
      if (host) consider(host, match.index ?? 0);
    }
    for (const match of source.text.matchAll(quotedPattern)) {
      const host = hostLike(match[2]);
      if (host) consider(host, match.index ?? 0);
    }
    for (const match of source.text.matchAll(RELATIVE_AI_ENDPOINT)) {
      const path = match[2];
      if (!path) continue;
      const absolute = (() => {
        try {
          return new URL(path, targetUrl || "https://target.invalid").href;
        } catch {
          return null;
        }
      })();
      if (!absolute) continue;
      const signals = aiSignals({
        url: absolute,
        text: source.text.slice(
          Math.max(0, (match.index ?? 0) - 500),
          (match.index ?? 0) + 500,
        ),
      });
      if (signals.length === 0) continue;
      const line = lineAt(source.text, match.index ?? 0);
      addCall({
        kind: "source",
        method: "GET",
        url: absolute,
        host: targetHost,
        file: source.path,
        line,
        function_name: functionAt(functions, source.path, line),
        snippet: lineText(source.text, line),
        confidence: "static-call",
        same_origin: true,
        assumed: true,
        ai_signals: signals,
      });
    }
    for (const match of source.text.matchAll(DYNAMIC_IMPORT)) {
      const target = match[1] || match[2] || match[3];
      if (!target) continue;
      const absolute = (() => {
        try {
          return new URL(target, targetUrl || undefined).href;
        } catch {
          return null;
        }
      })();
      if (!absolute) continue;
      const signals = aiSignals({
        url: absolute,
        kind: "dynamic-import",
        text: source.text.slice(
          Math.max(0, (match.index ?? 0) - 600),
          (match.index ?? 0) + 600,
        ),
      });
      if (signals.length === 0) continue;
      addCall({
        kind: "dynamic-import",
        method: "GET",
        url: absolute,
        host: hostOf(absolute),
        file: source.path,
        line: lineAt(source.text, match.index ?? 0),
        function_name: functionAt(
          functions,
          source.path,
          lineAt(source.text, match.index ?? 0),
        ),
        snippet: lineText(source.text, lineAt(source.text, match.index ?? 0)),
        assumed: true,
        ai_signals: signals,
      });
    }
    for (const hit of hits.values()) {
      const provider = hit.provider;
      const models = fileModels
        .filter((model) =>
          provider
            ? !model.provider || model.provider === provider.id
            : !model.provider,
        )
        .map((model) => model.model);
      addCall({
        kind: "source",
        host: hit.host,
        file: source.path,
        line: hit.line,
        function_name: functionAt(functions, source.path, hit.line),
        snippet: lineText(source.text, hit.line),
        confidence: hit.context ? "static-call" : "static-reference",
        models,
        ...(hit.signals?.length
          ? { assumed: true, same_origin: true, ai_signals: hit.signals }
          : {}),
      });
    }
    // A model assignment without a provider host in the same file is still a
    // finding. Keep it as an assumed model entry instead of dropping it because
    // no URL was next to it.
    if (![...hits.values()].some((hit) => hit.provider)) {
      for (const model of fileModels.filter((item) => !item.provider)) {
        addCall({
          kind: "source-model",
          host: null,
          file: source.path,
          line: null,
          model: model.model,
          models: [model.model],
          assumed: true,
        });
      }
    }
  }

  calls.forEach((call, index) => {
    call.pointer = `/calls/${index}`;
  });
  for (const entry of providers.values()) {
    entry.calls = entry.calls.map((call) => call.pointer);
    entry.models = unique(entry.models).sort(compareStrings);
  }
  for (const entry of unknowns.values()) {
    entry.calls = entry.calls.map((call) => call.pointer);
  }

  const aiCalls = calls.filter((call) => call.ai === true);
  const status = String(capture?.completeness?.status || "unknown");
  const missing = (
    Array.isArray(capture?.completeness?.missing_sections)
      ? capture.completeness.missing_sections
      : []
  ).filter((section) => typeof section === "string" && section);
  const retained = Number.isInteger(capture?.events?.retained)
    ? capture.events.retained
    : Array.isArray(capture?.events?.items)
      ? capture.events.items.length
      : 0;
  const captureComplete = status === "complete" && missing.length === 0;
  const scriptsScanned = sourceMeta.filter(
    (source) =>
      source.kind === "script" ||
      source.kind === "source" ||
      source.kind === "inline" ||
      source.kind === "capture",
  ).length;
  const scriptRequests = unique(
    [...wire.values()]
      .filter(
        (entry) =>
          /^(?:script|worker)$/i.test(entry.resource_type || "") ||
          /\.m?js(?:$|[?#])/i.test(entry.url || ""),
      )
      .map((entry) => entry.url)
      .filter(Boolean),
  );
  const capturedActions = Number.isInteger(capture?.scenario?.action_count)
    ? capture.scenario.action_count
    : Number.isInteger(capture?.parameters?.actions?.length)
      ? capture.parameters.actions.length
      : Math.max(
          0,
          (Array.isArray(capture?.steps) ? capture.steps.length : 0) - 1,
        );
  const performedActions = Math.max(
    0,
    (Array.isArray(capture?.steps) ? capture.steps.length : 0) - 1,
  );
  const policy = (value, { expected, observed, reason }) => {
    const item = value && typeof value === "object" ? value : {};
    const expectedCount = Number.isInteger(item.expected)
      ? item.expected
      : Number.isInteger(expected)
        ? expected
        : null;
    const observedCount = Number.isInteger(item.observed)
      ? item.observed
      : Number.isInteger(observed)
        ? observed
        : null;
    const complete =
      item.complete === false
        ? false
        : expectedCount !== null && observedCount !== null
          ? observedCount >= expectedCount
          : item.complete !== false;
    return {
      expected: expectedCount,
      observed: observedCount,
      complete,
      ...(item.reason ? { reason: String(item.reason) } : {}),
      ...(complete || !reason ? {} : { gap: reason }),
    };
  };
  const sourcesComplete = scriptsScanned > 0;
  const denominators = {
    routes: policy(coverage.routes, {
      expected: null,
      observed: null,
      reason:
        "Nicht alle inventarisierten Routen wurden gerendert und als Beleg verknüpft.",
    }),
    actions: policy(coverage.actions, {
      expected: capturedActions,
      observed: performedActions,
      reason:
        "Nicht alle im Szenario vorgesehenen Aktionen wurden ausgeführt und belegt.",
    }),
    sources: policy(coverage.sources, {
      expected: scriptRequests.length || scriptsScanned,
      observed: scriptsScanned,
      reason:
        "Nicht alle im Netzverkehr referenzierten Skripte/Worker oder Quelldateien wurden gelesen.",
    }),
  };
  if (!sourcesComplete) {
    denominators.sources.complete = false;
    denominators.sources.gap =
      "Es wurde keine Skript- oder Quelldatei gescannt; eine Abwesenheit ist nicht belegbar.";
  }
  if (!captureComplete)
    denominators.capture = {
      expected: 1,
      observed: 0,
      complete: false,
      gap: `Die Aufnahme meldet "${status}"${missing.length ? ` (${missing.join(", ")})` : ""}.`,
    };
  else
    denominators.capture = {
      expected: 1,
      observed: 1,
      complete: true,
    };
  const coverageGaps = Object.entries(denominators)
    .filter(([, value]) => value.complete === false)
    .map(([name, value]) => `${name}: ${value.gap || "unvollständig"}`);
  const absenceStatus =
    aiCalls.length > 0
      ? "falsified"
      : coverageGaps.length === 0
        ? "observed-absent"
        : "unknown";
  const absenceConfirmed = absenceStatus === "observed-absent";
  const unobserved = [
    {
      id: "server-side-provider-calls",
      status: "unobserved",
      why: "Ein serverseitiger Aufruf hinter Proxy, Worker oder Backend ist im Browser nicht sichtbar; er kann durch das Inventar weder belegt noch ausgeschlossen werden.",
    },
    ...(scriptRequests.length > scriptsScanned
      ? [
          {
            id: "unscanned-script-bodies",
            status: "unobserved",
            why: `${scriptRequests.length - scriptsScanned} referenzierte Skript-/Worker-URL(s) haben keinen gelesenen Quelltext.`,
          },
        ]
      : []),
  ];
  const absenceWhy =
    aiCalls.length > 0
      ? `${aiCalls.length} KI-, Gateway- oder unbekannte Aufrufe wurden beobachtet; eine Abwesenheitsbehauptung wäre falsch.`
      : coverageGaps.length > 0
        ? `Die Nenner sind unvollständig; daraus ist keine Abwesenheit ableitbar: ${coverageGaps.join("; ")}.`
        : `Begrenzte Negativaussage der Homepage-Aufnahme${targetUrl ? ` (${targetUrl})` : ""}: Die Aufnahme, ${denominators.actions.observed ?? 0}/${denominators.actions.expected ?? 0} Aktionen und ${scriptsScanned} gescannte Skript-/Quelldatei(en) enthalten keinen KI- oder Gateway-Aufruf; der Routen-Sweep prüft nur das Rendern von ${denominators.routes.observed ?? 0}/${denominators.routes.expected ?? 0} Seiten, nicht deren KI-Verkehr; kein vollständiger KI-Nachweis: andere Seiten, spätere Navigationen und serverseitige Provider-Aufrufe bleiben unobserved.`;

  return {
    schema: SERVICES_SCHEMA,
    schema_version: SERVICES_SCHEMA_VERSION,
    target: { url: targetUrl || null, host: targetHost || null },
    capture: { status, missing_sections: missing, events_retained: retained },
    coverage: {
      sources_scanned: sourceMeta.length,
      scripts_scanned: scriptsScanned,
      script_requests: scriptRequests.length,
      bytes_scanned: sourceMeta.reduce(
        (sum, source) => sum + (source.bytes || 0),
        0,
      ),
      denominators,
    },
    sources: sourceMeta,
    providers: [...providers.values()].sort((left, right) =>
      compareStrings(left.id, right.id),
    ),
    unknowns: [...unknowns.values()].sort((left, right) =>
      compareStrings(
        left.host || left.model || "",
        right.host || right.model || "",
      ),
    ),
    calls,
    absence: {
      status: absenceStatus,
      ...(absenceConfirmed
        ? {
            scope: {
              statement:
                "begrenzte Negativaussage der Homepage-Aufnahme; kein vollständiger KI-Nachweis",
              target: targetUrl || null,
              excludes: [
                "andere Seiten",
                "spätere Navigationen",
                "ungescannte Skripte",
                "serverseitige Provider-Aufrufe",
              ],
            },
          }
        : {}),
      confirmed: absenceConfirmed,
      ai_calls: aiCalls.length,
      service_calls: calls.length - aiCalls.length,
      total_calls: calls.length,
      capture_status: status,
      missing_sections: missing,
      events_retained: retained,
      scripts_scanned: scriptsScanned,
      denominators,
      gaps: coverageGaps,
      unknowns: unobserved,
      why: absenceWhy,
    },
  };
}
