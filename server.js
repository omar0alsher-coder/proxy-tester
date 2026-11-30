const express = require("express");
const cors = require("cors");
const axios = require("axios");
const { HttpsProxyAgent } = require("https-proxy-agent");
const { SocksProxyAgent } = require("socks-proxy-agent");
const path = require("path");

const app = express();
app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, "public")));

let allProxies = [];
let workingProxies = [];
let testedProxies = new Set();
let isRunning = false;
let currentIndex = 0;
let statusMsg = "جاهز للبدء";

// مصادر ضخمة
const SOURCES = [
  { url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks4.txt", protocol: "socks4" },
  { url: "https://raw.githubusercontent.com/TheSpeedX/PROXY-List/master/socks5.txt", protocol: "socks5" },
  { url: "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/monosans/proxy-list/main/proxies/socks5.txt", protocol: "socks5" },
  { url: "https://raw.githubusercontent.com/proxifly/free-proxy-list/main/proxies/all/data.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/dinoz0rg/proxy-list/main/scraped_proxies/http.txt", protocol: "http" },
  { url: "https://raw.githubusercontent.com/xyzs996/free-proxy-health-list/main/proxies/countries/eg/data.txt", protocol: "http" }, // مصر
  { url: "https://raw.githubusercontent.com/xyzs996/free-proxy-health-list/main/proxies/countries/sa/data.txt", protocol: "http" }, // السعودية
  { url: "https://raw.githubusercontent.com/xyzs996/free-proxy-health-list/main/proxies/countries/ae/data.txt", protocol: "http" }  // الإمارات
];

function getFlagEmoji(countryCode) {
  if (!countryCode || countryCode === 'UN') return '🌐';
  try {
    const codePoints = countryCode.toUpperCase().split('').map(char => 127397 + char.charCodeAt());
    return String.fromCodePoint(...codePoints);
  } catch(e) { return '🌐'; }
}

async function fetchProxies() {
  statusMsg = "جاري جلب البروكسيات من المصادر...";
  const set = new Set();
  for (const src of SOURCES) {
    try {
      const { data } = await axios.get(src.url, { timeout: 15000 });
      const lines = String(data).split("\n");
      for (const line of lines) {
        const l = line.trim();
        if (!l || l.startsWith("#")) continue;
        set.add(l.includes("://") ? l : src.protocol + "://" + l);
      }
    } catch (e) { console.log("فشل جلب: " + src.url); }
  }
  return Array.from(set);
}

function makeAgent(proxyUrl) {
  return proxyUrl.startsWith("socks") ? new SocksProxyAgent(proxyUrl) : new HttpsProxyAgent(proxyUrl);
}

// اختبار سريع باستخدام ipify
async function testProxy(proxyUrl) {
  try {
    const agent = makeAgent(proxyUrl);
    const start = Date.now();
    const r = await axios.get("http://api.ipify.org?format=json", { 
      httpsAgent: agent, httpAgent: agent, proxy: false, 
      timeout: 6000, validateStatus: () => true 
    });
    if (r.status === 200) return { working: true, latency: Date.now() - start };
    return { working: false };
  } catch { return { working: false }; }
}

// جلب الدولة بالعربي (موقع مضمون بدون حظر)
async function getCountryInfo(ip) {
  try {
    const r = await axios.get(`https://ipwho.is/${ip}?lang=ar`, { timeout: 5000 });
    if (r.data && r.data.success) {
      return { 
        country: r.data.country || "غير معروف", 
        countryCode: r.data.country_code || "UN",
        flag: getFlagEmoji(r.data.country_code)
      };
    }
  } catch (e) {}
  return { country: "غير معروف", countryCode: "UN", flag: "🌐" };
}

// محرك الفحص (1x1)
async function startTestingLoop() {
  if (isRunning) return;
  isRunning = true;
  statusMsg = "بدء دورة الفحص...";
  
  if (allProxies.length === 0) {
    allProxies = await fetchProxies();
    currentIndex = 0;
  }

  for (let i = currentIndex; i < allProxies.length; i++) {
    if (!isRunning) break; // لو اتوقفنا
    currentIndex = i;
    const p = allProxies[i];
    
    if (testedProxies.has(p)) continue;
    
    statusMsg = `جاري فحص: ${i + 1} من أصل ${allProxies.length}`;
    
    const res = await testProxy(p);
    testedProxies.add(p);
    
    if (res.working) {
      const [protocol, ipPort] = p.split("://");
      const [ip, port] = ipPort.split(":");
      const geo = await getCountryInfo(ip);
      
      // التأكد إنه مش متضاف قبل كده
      const exists = workingProxies.find(w => w.ip === ip && w.port === parseInt(port));
      if (!exists) {
        workingProxies.push({ 
          protocol, ip, port: parseInt(port), 
          latency: res.latency, 
          ...geo 
        });
      }
    }
    
    // تأخير بسيط جداً عشان السيرفر ميهنجش
    if (i % 5 === 0) await new Promise(r => setTimeout(r, 200));
  }
  
  isRunning = false;
  statusMsg = "انتهى الفحص الشامل";
}

// API Routes
app.get("/api/proxies", (req, res) => res.json(workingProxies));
app.get("/api/proxies/egypt", (req, res) => res.json(workingProxies.filter(p => p.countryCode === "EG")));
app.get("/api/proxies/arab", (req, res) => {
  const A = ["EG","SA","AE","KW","QA","BH","OM","JO","LB","IQ","SY","YE","PS","SD","LY","TN","DZ","MA","MR"];
  res.json(workingProxies.filter(p => A.includes(p.countryCode)));
});

app.get("/api/status", (req, res) => res.json({ 
  isRunning, 
  statusMsg, 
  totalFetched: allProxies.length, 
  currentIndex: currentIndex,
  totalWorking: workingProxies.length
}));

app.post("/api/check-all", (req, res) => {
  startTestingLoop().catch(console.error);
  res.json({ ok: true });
});

app.post("/api/check", async (req, res) => {
  const { proxy, url } = req.body;
  if (!proxy) return res.status(400).json({ error: "أدخل بروكسي" });
  res.json(await testProxy(proxy.includes("://") ? proxy : "http://" + proxy));
});

app.get("*", (req, res) => res.sendFile(path.join(__dirname, "public", "index.html")));

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log("🚀 السيرفر يعمل على " + PORT);
  fetchProxies().then(p => { allProxies = p; console.log("تم جلب " + p.length + " بروكسي."); });
});
