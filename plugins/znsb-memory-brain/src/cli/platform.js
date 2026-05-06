'use strict';

const fs = require('fs');
const { execSync } = require('child_process');

const isWindows = process.platform === 'win32';
const isMac = process.platform === 'darwin';

function findExecutable(name) {
  const cmd = isWindows ? `where.exe ${name} 2>nul` : `which ${name} 2>/dev/null`;
  try {
    const result = execSync(cmd, { encoding: 'utf-8' }).trim();
    return isWindows ? result.split(/\r?\n/)[0].trim() : result;
  } catch {
    return null;
  }
}

function createSymlink(target, linkPath, type) {
  if (isWindows) {
    if (type === 'dir') {
      if (fs.existsSync(linkPath)) {
        fs.rmSync(linkPath, { recursive: true, force: true });
      }
      fs.symlinkSync(target, linkPath, 'junction');
    } else {
      if (fs.existsSync(linkPath)) {
        fs.rmSync(linkPath, { force: true });
      }
      try {
        fs.symlinkSync(target, linkPath, 'file');
      } catch (e) {
        if (e.code === 'EPERM') {
          fs.copyFileSync(target, linkPath);
        } else {
          throw e;
        }
      }
    }
  } else {
    if (fs.existsSync(linkPath) || fs.lstatSync(linkPath, { throwIfNoEntry: false })) {
      fs.unlinkSync(linkPath);
    }
    fs.symlinkSync(target, linkPath, type === 'dir' ? 'dir' : 'file');
  }
}

function removeSymlink(linkPath) {
  if (fs.existsSync(linkPath)) {
    fs.rmSync(linkPath, { recursive: true, force: true });
  }
}

module.exports = { isWindows, isMac, findExecutable, createSymlink, removeSymlink };
