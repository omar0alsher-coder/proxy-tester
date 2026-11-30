const express = require("express");
const cors = require("cors");
const axios = require("axios");
const { HttpsProxyAgent } = require("https-proxy-agent");
const { SocksProxyAgent } = require("socks-proxy-agent");
const cron = require("node-cron");
const path = require("path");

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

let workingProxies = [];
let checking = false;
let lastCycle = null;
let totalFetched = 0;

// قائمة ضخمة من مصادر البروكسيات العالمية والمحلية (مئات الآلاف من البروكسيات)
const SOURCES = [
  // مصادر ضخمة وعالمية
  { url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks4.txt", protocol: "socks4" },
  { url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt", protocol: "socks5" },
  { url: "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt", protocol: "socks5" },
  { url: "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/dinoz0rg/proxy-list/main/scraped_proxies/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/dinoz0rg/proxy-list/main/scraped_proxies/socks4.txt", protocol: "socks4" },
  { url: "https://raw.githubusercontent.com/dinoz0rg/proxy-list/main/scraped_proxies/socks5.txt", protocol: "socks5" },
  { url: "https://raw.githubusercontent.com/theriturajps/proxy-list/main/proxies.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/officialputuid/KangProxy/main/xResults/Proxies.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/socks4.txt", protocol: "socks4" },
  { url: "https://raw.githubusercontent.com/ALIILAPRO/Proxy/main/socks5.txt", protocol: "socks5" },
  { url: "https://raw.githubusercontent.com/stormsia/proxy-list/main/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/stormsia/proxy-list/main/socks5.txt", protocol: "socks5" },
  { url: "https://raw.githubusercontent.com/clarketm/proxy-list/master/proxy-list-raw.txt", protocol: "http" },
  
  // مصادر متخصصة في مصر والدول العربية
  { url: "https://raw.githubusercontent.com/xyzs996/free-proxy-health-list/main/proxies/countries/eg/data.txt", protocol: "http" }, // مصر
  { url: "https://raw.githubusercontent.com/xyzs996/free-proxy-health-list/main/proxies/countries/sa/data.txt", protocol: "http" }, // السعودية
  { url: "https://raw.githubusercontent.com/xyzs996/free-proxy-health-list/main/proxies/countries/ae/data.txt", protocol: "http" }, // الإمارات
  { url: "https://raw.githubusercontent.com/xyzs996/free-proxy-health-list/main/proxies/countries/ma/data.txt", protocol: "http" }, // المغرب
  { url: "https://raw.githubusercontent.com/xyzs996/free-proxy-health-list/main/proxies/countries/dz/data.txt", protocol: "http" }, // الجزائر
  { url: "https://raw.githubusercontent.com/xyzs996/free-proxy-health-list/main/proxies/countries/tn/data.txt", protocol: "http" }, // تونس
  
  // المزيد من المصادر المتجددة
  { url: "https://raw.githubusercontent.com/Vann-Dev/proxy-list/main/proxies/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/Vann-Dev/proxy-list/main/proxies/socks5.txt", protocol: "socks5" },
  { url: "https://raw.githubusercontent.com/UmairMughal901/proxy-list/main/proxies.txt", protocol: "http" }
];

async function fetchProxies() {
  const set = new Set();
  for (const src of SOURCES) {
    try {
      const { data } = await axios.get(src.url, { timeout: 20000 });
      for (const raw of String(data).split("\n")) {
        const line = raw.trim();
        if (!line || line.startsWith("#")) continue;
        let entry = line.includes("://") ? line : src.protocol + "://" + line;
        set.add(entry);
      }
    } catch (e) { console.log("⚠️ فشل جلب: " + src.url); }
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
    const r = await axios.get(targetUrl, { 
      httpsAgent: agent, httpAgent: agent, proxy: false, 
      timeout: 8000, validateStatus: () => true 
    });
    return (r.status >= 200 && r.status < 400) ? { working: true, latency: Date.now() - start } : { working: false };
  } catch { return { working: false }; }
}

async function getCountry(ip) {
  try {
    const r = await axios.get("http://ip-api.com/json/" + ip + "?fields=country,countryCode", { timeout: 5000 });
    return { country: r.data.country || "Unknown", countryCode: r.data.countryCode || "UN" };
  } catch { return { country: "Unknown", countryCode: "UN" }; }
}

async function runCycle() {
  if (checking) return;
  checking = true;
  console.log("🔄 بدء دورة الفحص الشاملة...");
  
  const list = await fetchProxies();
  totalFetched = list.length;
  console.log("📦 تم جلب " + totalFetched + " بروكسي من جميع المصادر العالمية.");
  
  const BATCH = 100; // فحص 100 بروكسي في نفس الوقت لتسريع العملية
  let added = 0;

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
        workingProxies.push({ 
          protocol, ip, port: parseInt(port), 
          latency: r.latency, lastChecked: Date.now(), 
          ...geo 
        });
        added++;
      }
    }
    if ((i + BATCH) % 1000 === 0) {
      console.log(`⏳ تم فحص ${Math.min(i + BATCH, list.length)} من أصل ${list.length}... الشغال حتى الآن: ${workingProxies.length}`);
    }
  }
  
  checking = false;
  lastCycle = new Date().toISOString();
  console.log(`🎉 انتهت الدورة. إجمالي الشغال: ${workingProxies.length}`);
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
app.get("/api/status", (req, res) => res.json({ checking, lastCycle, total: workingProxies.length, fetched: totalFetched }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log("🚀 السيرفر يعمل على المنفذ " + PORT);
  setTimeout(runCycle, 3000);
  cron.schedule("0 */4 * * *", runCycle); // يفحص كل 4 ساعات تلقائياً
});
