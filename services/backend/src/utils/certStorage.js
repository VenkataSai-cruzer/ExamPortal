const fs = require('fs');
const path = require('path');

function getStorageDir() {
  const dir = process.env.CBT_CERT_STORAGE_DIR || path.join(process.env.CBT_DATA_DIR || path.join(__dirname, '..', '..', 'data'), 'certificates');
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function filePathFor(certNumber) {
  return path.join(getStorageDir(), `${certNumber}.pdf`);
}

function save(certNumber, buffer) {
  const fp = filePathFor(certNumber);
  fs.writeFileSync(fp, buffer);
  return fp;
}

function read(certNumber) {
  const fp = filePathFor(certNumber);
  if (fs.existsSync(fp)) return fs.readFileSync(fp);
  return null;
}

function exists(certNumber) {
  return fs.existsSync(filePathFor(certNumber));
}

module.exports = { getStorageDir, filePathFor, save, read, exists };
