// Types for setup-lib.mjs, so the TypeScript tests can import it.
export declare const KV_PLACEHOLDER: string;
export declare const ORIGIN_PLACEHOLDER: string;
export declare function parseGitHubRemote(url: string): { owner: string; repo: string } | undefined;
export declare function pagesSite(owner: string, repo: string): { origin: string; url: string };
export declare function originOf(siteUrl: string): string;
export declare function tomlStatus(toml: string): { kvId: string | undefined; origins: string[] };
export declare function updateToml(toml: string, change: { kvId?: string; origin?: string }): string;
export declare function parseKvId(output: string): string | undefined;
export declare function parseWorkerUrl(output: string): string | undefined;
export interface AppManifest {
  name: string;
  url: string;
  description: string;
  public: boolean;
  default_permissions: Record<string, "read" | "write">;
  default_events: string[];
  hook_attributes: { url: string; active: boolean };
  redirect_url: string;
}
export declare function appManifest(o: { owner: string; siteUrl: string; redirectUrl: string }): AppManifest;
export declare function createAppFromManifest(o: {
  owner: string;
  siteUrl: string;
  org?: string;
  open: (url: string) => Promise<void>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): Promise<{ id: string; slug: string; pem: string; htmlUrl: string }>;
