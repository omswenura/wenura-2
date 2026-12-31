const { initializeApp, applicationDefault } = require('firebase-admin/app');
const { getFirestore } = require('firebase-admin/firestore');
const { flows } = require('./catalogue.json');

async function seed() {
  const projectId = process.argv[2];
  if (!projectId || !/^[a-z][a-z0-9-]{5,29}$/.test(projectId)) {
    throw new Error('Supply the exact Firebase project ID.');
  }
  const options = { projectId };
  if (!process.env.FIRESTORE_EMULATOR_HOST) options.credential = applicationDefault();
  const db = getFirestore(initializeApp(options));
  try {
    const batch = db.batch();
    for (const [category, flow] of Object.entries(flows)) {
      const { steps, specifications, packaging, document_types } = flow.definition;
      batch.set(db.collection('sparkCatalogue').doc(category), {
        id: flow.id, prefix: flow.prefix, steps: steps.map(step => step.id),
        specifications, packaging, document_types: Object.keys(document_types)
      });
    }
    await batch.commit();
    console.log('Installed ten Wenura workflows in ' + projectId + '.');
  } finally {
    await db.terminate();
  }
}

seed().catch(error => { console.error(error.message); process.exitCode = 1; });
