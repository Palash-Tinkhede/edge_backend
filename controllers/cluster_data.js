const fs = require('fs');
const { MongoClient } = require('mongodb');

// Configuration
const FILE_PATH = '/var/lib/pcsd/pcs_settings.conf';
const MONGO_URI = process.env.DATABASE; 
const DB_NAME = 'cluster_data';
const COLLECTION_NAME = 'settings';

let isUpdating = false;

async function updateMongo() {
    if (isUpdating) return; // Prevent overlapping updates
    isUpdating = true;

    const client = new MongoClient(MONGO_URI);
    try {
        console.log('Change detected. Syncing to MongoDB...');
        
        // Read and parse
        const rawData = fs.readFileSync(FILE_PATH, 'utf8');
        const jsonData = JSON.parse(rawData);

        await client.connect();
        const db = client.db(DB_NAME);
        await db.collection(COLLECTION_NAME).updateOne(
            { type: "pcs_config" },
            { $set: { data: jsonData, last_updated: new Date() } },
            { upsert: true }
        );

        console.log('Database updated successfully.');
    } catch (error) {
        console.error('Update failed:', error.message);
    } finally {
        await client.close();
        isUpdating = false;
    }
}

// Watch the file for changes
console.log(`Watching for changes on: ${FILE_PATH}`);

fs.watch(FILE_PATH, (eventType) => {
    if (eventType === 'change' || eventType === 'rename') {
        // Debounce: Wait 100ms to ensure the file write is finished
        setTimeout(updateMongo, 100);
    }
});

// Run once on startup to ensure DB matches the current file state
updateMongo();
