import dns from "node:dns/promises";

async function testDNS() {
  try {
    console.log("Testing resolve4...");
    const result = await dns.resolve4("smtp.gmail.com");
    console.log("DNS resolve4 SUCCESS:", result);
  } catch (error) {
    console.error("DNS resolve4 FAILED:", error);
  }
}

testDNS();