const { test } = require('node:test');
const assert = require('node:assert');
const { generateFrigateConfig, frigateInputUrl } = require('../src/utils/frigateConfig');

test('Android IP Webcam root URL becomes MJPEG /video ffmpeg input', () => {
  const cam = { slot: 1, protocol: 'mjpeg', host: '192.168.29.121', port: 8080, path: '/', username: null };
  assert.strictEqual(frigateInputUrl(cam, null),
    'ffmpeg:http://192.168.29.121:8080/video#video=h264');
  const yaml = generateFrigateConfig([cam]);
  assert.match(yaml, /lab_cam_1:/);
  assert.match(yaml, /person, cell phone/);
  assert.doesNotMatch(yaml, /lab_cam_2:/);
});

test('RTSP lab camera keeps credentials and both cameras included', () => {
  const yaml = generateFrigateConfig([
    { slot: 1, protocol: 'mjpeg', host: '192.168.1.50', port: 8080, path: '/video', username: null, password: null },
    { slot: 2, protocol: 'rtsp', host: '192.168.1.64', port: 554, path: '/Streaming/Channels/102', username: 'admin', password: 'p@ss' },
  ]);
  assert.match(yaml, /rtsp:\/\/admin:p%40ss@192\.168\.1\.64:554\/Streaming\/Channels\/102/);
  assert.match(yaml, /lab_cam_2:/);
  assert.match(yaml, /do NOT commit/);
});

test('no saved cameras is a clear error', () => {
  assert.throws(() => generateFrigateConfig([]), /Save Camera 1/);
});
