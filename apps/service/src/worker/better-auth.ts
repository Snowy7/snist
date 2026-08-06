import { betterAuth } from "better-auth";

export function createAuth(env: Env) {
  return betterAuth({
    appName: "Snist",
    database: env.DB,
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.APP_ORIGIN,
    basePath: "/api/auth",
    trustedOrigins: [env.APP_ORIGIN],
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      maxPasswordLength: 128,
    },
    rateLimit: {
      // Authentication writes are rate-limited by the Worker binding so the
      // limit remains consistent across isolates.
      enabled: false,
    },
    advanced: {
      useSecureCookies: env.APP_ORIGIN.startsWith("https://"),
    },
  });
}
