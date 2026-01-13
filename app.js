require("dotenv").config();
const express = require("express");
const app = express();
const cors = require("cors");
const { MongoClient } = require('mongodb');
require("./db/conn");
const router = require("./Routes/router");
const ping = require("ping");
const PORT = 4002;
const { createProxyMiddleware } = require("http-proxy-middleware");
const DB = process.env.DATABASE;
const { exec } = require("child_process");
const xml2js = require("xml2js");
const DB_NAME = 'test';
const COLLECTION_NAME = 'cluster_data';
const { execSync } = require('child_process');
// ==============================
// CSP FIX — ALLOW IFRAME EMBED
// ==============================

function getClusterName() {
  try {
    const output = execSync('sudo pcs status', {
      encoding: 'utf8'
    });

    const match = output.match(/^Cluster name:\s*(.+)$/m);
    return match ? match[1].trim() : 'unknown_cluster';

  } catch (err) {
    console.error('Failed to get cluster name:', err.message);
    return 'unknown_cluster';
  }
}
const syncLiveStatus = () => {
  // Use 'pcs status xml' which is supported in older versions
  exec("sudo pcs status xml", async (error, stdout, stderr) => {
    if (error) {
      console.error("Error fetching cluster status:", error);
      return;
    }

    const parser = new xml2js.Parser({ explicitArray: false });
    
    parser.parseString(stdout, async (err, result) => {
      if (err) {
        console.error("Failed to parse XML:", err);
        return;
      }

      const client = new MongoClient(DB);
      try {
  await client.connect();
  const db = client.db(DB_NAME);

  //console.log(result);

  // Base pacemaker object
  const pmResult = result?.['pacemaker-result'];

  if (!pmResult) {
    throw new Error('Invalid PCS result: pacemaker-result missing');
  }

  // Ensure PCS command succeeded
  if (pmResult.status?.$?.code !== '0') {
    throw new Error(`PCS error: ${pmResult.status?.$?.message}`);
  }
// Extract nodes safely
const nodesRaw = pmResult.nodes?.node;

if (!nodesRaw) {
  throw new Error('No nodes found in PCS output');
}

// Normalize to array
const nodes = Array.isArray(nodesRaw) ? nodesRaw : [nodesRaw];

// Determine cluster status
const allOnline = nodes.every(n => n.$?.online === 'true');
const statusLabel = allOnline ? 'running' : 'degraded';

// Cluster-level metadata
const clusterName = getClusterName();

const stackType = pmResult.summary?.stack?.$?.type || 'unknown';
const hasQuorum = pmResult.summary?.current_dc?.$?.with_quorum === 'true';
// Normalize node data
const normalizedNodes = nodes.map(n => ({
  name: n.$.name,
  id: n.$.id,
  online: n.$.online === 'true',
  health: n.$.health,
  is_dc: n.$.is_dc === 'true',
  resources_running: Number(n.$.resources_running),
  expected_up: n.$.expected_up === 'true'
}));
const { execSync } = require('child_process');


//console.log(clusterName)
// Summary
const nodesConfigured = Number(
  pmResult.summary?.nodes_configured?.$?.number || 0
);

const resourcesConfigured = Number(
  pmResult.summary?.resources_configured?.$?.number || 0
);

// Time normalization
const lastUpdate = pmResult.summary?.last_update?.$?.time
  ? new Date(pmResult.summary.last_update.$.time)
  : null;

// Final document
const clusterDoc = {
  name: clusterName,

  cluster: {
    name: clusterName,
    stack: stackType,
    status: statusLabel,
    quorum: hasQuorum
  },

  nodes: normalizedNodes,

  summary: {
    nodes_configured: nodesConfigured,
    resources_configured: resourcesConfigured
  },

  status: statusLabel,        // backward compatibility
  last_update: lastUpdate,
  last_checked: new Date()
};

// ---- DATABASE OPERATIONS ----
// Find DC node
const dcNode = normalizedNodes.find(n => n.is_dc === true);
if (!dcNode) throw new Error('No DC node found');
const dcNodeName = dcNode.name;
//console.log(dcNodeName)
// Delete existing documents related to this DC node
await db.collection(COLLECTION_NAME).deleteMany({
  nodes: { $elemMatch: { name: dcNodeName, is_dc: true } }
});

// 2. Insert fresh document
await db.collection(COLLECTION_NAME).insertOne(clusterDoc);


} catch (err) {
  console.error('MongoDB Update Error:', err);
} finally {
  await client.close();
}

    });
  });
};

setInterval(syncLiveStatus, 60000);


// ==============================
// MIDDLEWARE
// ==============================
app.use(express.json());

app.use(cors({
    origin: '*', // CORS ≠ CSP (this does NOT fix iframe issues)
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    credentials: false
}));

app.use(router);

// ==============================
// SERVER START
// ==============================

app.get('/api/cluster-data', async (req, res) => {
    const client = new MongoClient(DB);

    try {
        await client.connect();
        const db = client.db(DB_NAME);

        const configs = await db
            .collection(COLLECTION_NAME)
            .find({})
            .toArray();
            //console.log(configs)

        if (!configs || configs.length === 0) {
            return res.status(404).json({
                error: "No cluster data found in database."
            });
        }

        res.json(configs);
    } catch (error) {
        res.status(500).json({
            error: "Failed to fetch data"
        });
    } finally {
        await client.close();
    }
});


app.get("/api/node-data", async (req, res) => {
  const client = new MongoClient(DB);

  try {
    await client.connect();
    const db = client.db(DB_NAME);

    const nodes = await db
      .collection("nodes")
      .find({})
      .toArray();

    if (!nodes || nodes.length === 0) {
      return res.status(404).json({
        error: "No nodes data found in database.",
      });
    }

    // Ping each node to determine status
    const nodesWithStatus = await Promise.all(
      nodes.map(async (node) => {
        let status = "unknown";

        if (node.ip_address) {
          try {
            const result = await ping.promise.probe(node.ip_address, {
              timeout: 2,
              extra: ["-c", "1"],
            });

            status = result.alive ? "online" : "offline";
          } catch (err) {
            status = "offline";
          }
        }

        return {
          ...node,
          status,
        };
      })
    );

    res.json(nodesWithStatus);
  } catch (error) {
    console.error("Node fetch error:", error);
    res.status(500).json({
      error: "Failed to fetch data",
    });
  } finally {
    await client.close();
  }
});

app.listen(PORT, () => {
    console.log(`Server started at Port: ${PORT}`);
});
