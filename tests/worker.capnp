using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [(name = "screenless", worker = (
    compatibilityDate = "2026-10-01",
    compatibilityFlags = ["nodejs_compat", "global_fetch_strictly_public", "fetch_redirect_error"],
    modules = [
      (name = "test.mjs", esModule = embed "worker.mjs"),
      (name = "worker.js", esModule = embed "../.wrangler/smoke/worker.js")
    ]
  )), (name = "customer", worker = (
    compatibilityDate = "2026-10-01",
    compatibilityFlags = ["nodejs_compat", "global_fetch_strictly_public", "fetch_redirect_error"],
    modules = [
      (name = "test.mjs", esModule = embed "worker-customer.mjs"),
      (name = "worker.js", esModule = embed "../.wrangler/smoke/worker.js"),
      (name = "auth.sql", text = embed "../migrations/0001_auth.sql"),
      (name = "background.sql", text = embed "../migrations/0002_background_home.sql")
    ],
    durableObjectNamespaces = [(className = "TestDatabase", uniqueKey = "test-customer-auth", enableSql = true)],
    durableObjectStorage = (localDisk = "test-storage"),
    bindings = [(name = "DB", durableObjectNamespace = "TestDatabase")]
  )), (name = "test-storage", disk = (path = ".wrangler/smoke", writable = true))]
);
