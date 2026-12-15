#!/usr/bin/env node
// Exercise a service container using only Node's standard library.

import net from 'node:net';

if (!process.version.startsWith('v22.')) throw new Error(`Expected Node 22 container, got ${process.version}`);
const host = process.env.REDIS_HOST || '127.0.0.1';
const port = Number(process.env.REDIS_PORT || 6379);
const key = `arc-fed:${process.env.GITHUB_RUN_ID}`;
const socket = net.createConnection({ host, port });
let response = '';
const timer = setTimeout(() => {
  socket.destroy();
  throw new Error(`Timed out waiting for Redis at ${host}:${port}`);
}, 10000);

socket.on('connect', () => {
  // RESP: SET key verified, then GET key.
  socket.write(`*3\r\n$3\r\nSET\r\n$${key.length}\r\n${key}\r\n$8\r\nverified\r\n`);
  socket.write(`*3\r\n$3\r\nGET\r\n$${key.length}\r\n${key}\r\n`);
});
socket.on('data', (chunk) => {
  response += chunk.toString('utf8');
  if (response.includes('\r\n$8\r\nverified\r\n')) {
    clearTimeout(timer);
    socket.end();
    if (!response.startsWith('+OK\r\n')) throw new Error(`Unexpected Redis response: ${response}`);
    console.log(`Node ${process.version} container completed SET/GET against Redis at ${host}:${port}`);
  }
});
socket.on('error', (error) => {
  clearTimeout(timer);
  throw error;
});
