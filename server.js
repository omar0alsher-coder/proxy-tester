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

// مصادر محددة لضمان الجودة والسرعة
const SOURCES = [
  { url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks4.txt", protocol: "socks4" },
  { url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt", protocol: "socks5" },
  { url: "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/dinoz0rg/proxy-list/main/scraped_proxies/http.txt", protocol: "http" }
];

// دالة لتوليد علم الدولة من كود الدولة
function getFlagEmoji(countryCode) {
  if (!countryCode || countryCode === 'UN') return '🌐';
  const codePoints = countryCode.toUpperCase().split('').map(char => 127397 + char.charCodeAt());
  return String.fromCodePoint(...codePoints);
}

async function fetchProxies() {
  const set = new Set();
  // بنجيب عينة من كل مصدر عشان منغرقش السيرفر
  for (const src of SOURCES) {
    try {
      const { data } = await axios.get(src.url, { timeout: 15000 });
      const lines = String(data).split("\n");
      // نأخد أول 2000 سطر من كل مصدر كحد أقصى للسرعة
      for (let i = 0; i < Math.min(lines.length, 2000); i++) {
        const line = lines[i].trim();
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

async function testProxy(proxyUrl, targetUrl = "http://www.google.com/generate_204") {
  try {
    const agent = makeAgent(proxyUrl);
    const start = Date.now();
    // استخدام جوجل عشان أسرع في الرد من httpbin
    const r = await axios.get(targetUrl, { 
      httpsAgent: agent, httpAgent: agent, proxy: false, 
      timeout: 5000, validateStatus: () => true 
    });
    return (r.status >= 200 && r.status < 400) ? { working: true, latency: Date.now() - start } : { working: false };
  } catch { return { working: false }; }
}

async function getCountryInfo(ip) {
  try {
    // lang=ar عشان يجيب اسم الدولة بالعربي
    const r = await axios.get("http://ip-api.com/json/" + ip + "?fields=country,countryCode&lang=ar", { timeout: 3000 });
    const code = r.data.countryCode || "UN";
    return { 
      country: r.data.country || "غير معروف", 
      countryCode: code,
      flag: getFlagEmoji(code)
    };
  } catch { return { country: "غير معروف", countryCode: "UN", flag: "🌐" }; }
}

async function runCycle() {
  if (checking) return;
  checking = true;
  console.log("🔄 بدء دورة الفحص...");
  
  const list = await fetchProxies();
  totalFetched = list.length;
  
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
        const geo = await getCountryInfo(ip);
        workingProxies.push({ 
          protocol, ip, port: parseInt(port), 
          latency: r.latency, lastChecked: Date.now(), 
          ...geo 
        });
      }
    }
    // بنحدث كل 500 بروكسي عشان نوفر موارد السيرفر
    if ((i + BATCH) % 500 === 0) {
      console.log(`⏳ تم فحص ${Math.min(i + BATCH, list.length)}... الشغال: ${workingProxies.length}`);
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
  res.json(await testProxy(proxy.includes("://") ? proxy : "http://" + proxy, url || "http://www.google.com/generate_204"));
});
app.post("/api/check-all", (req, res) => { runCycle().catch(()=>{}); res.json({ ok: true }); });
app.get("/api/status", (req, res) => res.json({ checking, lastCycle, total: workingProxies.length, fetched: totalFetched }));
app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log("🚀 السيرفر يعمل على " + PORT);
  setTimeout(runCycle, 2000);
  cron.schedule("0 * * * *", runCycle); // فحص كل ساعة
});
