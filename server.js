const express = require("express");
const cors = require("cors");
const axios = require("axios");
const { HttpsProxyAgent } = require("https-proxy-agent");
const { SocksProxyAgent } = require("socks-proxy-agent");
const webpush = require("web-push");
const cron = require("node-cron");
const path = require("path");

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

const VAPID_PUB = process.env.VAPID_PUBLIC_KEY || "";
const VAPID_PRIV = process.env.VAPID_PRIVATE_KEY || "";
if (VAPID_PUB && VAPID_PRIV) webpush.setVapidDetails("mailto:admin@example.com", VAPID_PUB, VAPID_PRIV);

let workingProxies = [];
let subscriptions = [];
let checking = false;
let lastCycle = null;

const SOURCES = [
  { url: "https://cdn.jsdelivr.net/gh/TheSpeedX/PROXY-List@master/http.txt", protocol: "http" },
  { url: "https://cdn.jsdelivr.net/gh/TheSpeedX/PROXY-List@master/socks4.txt", protocol: "socks4" },
  { url: "https://cdn.jsdelivr.net/gh/TheSpeedX/PROXY-List@master/socks5.txt", protocol: "socks5" }
];

async function fetchProxies() {
  const set = new Set();
  for (const src of SOURCES) {
    try {
      const { data } = await axios.get(src.url, { timeout: 15000 });
      for (const raw of String(data).split("\n")) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        let entry = line.includes("://") ? line : src.protocol + "://" + line;
        set.add(entry);
      }
    } catch (e) {}
  }
  return Array.from(set);
}

function makeAgent(proxyUrl) {
  return proxyUrl.startsWith("socks") ? new SocksProxyAgent(proxyUrl) : new HttpsProxyAgent(proxyUrl);
}

async function testProxy(proxyUrl, targetUrl = "https://httpbin.org/ip") {
  try {
    const agent = makeAgent(proxyUrl);
    const start = Date.now();
    const r = await axios.get(targetUrl, { httpsAgent: agent, httpAgent: agent, proxy: false, timeout: 10000, validateStatus: () => true });
    return (r.status >= 200 && r.status < 400) ? { working: true, latency: Date.now() - start } : { working: false };
  } catch { return { working: false }; }
}

async function getCountry(ip) {
  try {
    const r = await axios.get("http://ip-api.com/json/" + ip + "?fields=country,countryCode", { timeout: 5000 });
    return { country: r.data.country || "Unknown", countryCode: r.data.countryCode || "UN" };
  } catch { return { country: "Unknown", countryCode: "UN" }; }
}

function notify(title, body) {
  if (!VAPID_PUB) return;
  const payload = JSON.stringify({ title, body });
  subscriptions.forEach(s => webpush.sendNotification(s, payload).catch(() => {}));
}

async function runCycle() {
  if (checking) return;
  checking = true;
  const list = await fetchProxies();
  const BATCH = 50;
  for (let i = 0; i < list.length; i += BATCH) {
    const batch = list.slice(i, i + BATCH);
    const results = await Promise.all(batch.map(async url => ({ url, ...(await testProxy(url)) })));
    for (const r of results) {
      if (!r.working) continue;
      const [protocol, ipPort] = r.url.split("://");
      const [ip, port] = ipPort.split(":");
      const exists = workingProxies.find(w => w.ip === ip && w.port === parseInt(port));
      if (!exists) {
        const geo = await getCountry(ip);
        workingProxies.push({ protocol, ip, port: parseInt(port), latency: r.latency, lastChecked: Date.now(), ...geo });
        notify("✅ بروكسي شغال", protocol + "://" + ip + ":" + port + " · " + geo.country);
      }
    }
  }
  checking = false;
  lastCycle = new Date().toISOString();
}

app.get("/api/proxies", (req, res) => res.json(workingProxies));
app.get("/api/proxies/egypt", (req, res) => res.json(workingProxies.filter(p => p.countryCode === "EG")));
app.get("/api/proxies/arab", (req, res) => {
  const A = ["EG","SA","AE","KW","QA","BH","OM","JO","LB","IQ","SY","YE","PS","SD","LY","TN","DZ","MA","MR"];
  res.json(workingProxies.filter(p => A.includes(p.countryCode)));
});
app.post("/api/check", async (req, res) => {
  const { proxy, url } = req.body;
  if (!proxy) return res.status(400).json({ error: "أدخل بروكسي" });
  res.json(await testProxy(proxy.includes("://") ? proxy : "http://" + proxy, url || "https://httpbin.org/ip"));
});
app.post("/api/check-all", (req, res) => { runCycle().catch(()=>{}); res.json({ ok: true }); });
app.get("/api/status", (req, res) => res.json({ checking, lastCycle, total: workingProxies.length }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log("🚀 Server running on port " + PORT);
  setTimeout(runCycle, 3000);
  cron.schedule("*/15 * * * *", runCycle);
});
