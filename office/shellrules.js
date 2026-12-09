'use strict';
// Bash allowlist/denylist for code employees (cwd = project folder, never PowerShell). Used by runOnce in server.js.
// node and the Java toolchain (java, javac, jar, mvn/gradle and their ./mvnw ./gradlew wrappers) run without admin.
const SAFE = ['node', 'npm test', 'npm run', 'npm ci', 'npm install', 'npx',
  'java', 'javac', 'jar', 'mvn', 'gradle', './mvnw', './gradlew', 'mvnw', 'gradlew', 'mvnw.cmd', 'gradlew.bat',
  'python', 'python3', 'pytest', 'pip install', 'flutter test', 'flutter analyze', 'flutter pub get', 'dart analyze', 'dart test', 'tsc', 'git status', 'ls', 'dir', 'echo', 'mkdir', 'cp', 'mv', 'pwd', 'wc', 'test', 'cd'];
const BAD = ['git push', 'git remote', 'curl', 'wget', 'ssh', 'scp', 'sudo', 'rm -rf /', 'rm -rf ~', 'rmdir /s', 'del /s', 'format', 'shutdown', 'reg ', 'npm publish', 'npm -g', 'npm install -g', 'pip install --user', 'powershell', 'pwsh', 'git config', 'git credential', 'rm -rf', 'chmod', 'chown', 'nc', 'netcat', 'ftp', 'telnet', 'certutil', 'bitsadmin', 'cmdkey', 'schtasks', 'taskkill', 'kill', 'node -e', 'python -c', 'python3 -c',
  'java -jar /', 'mvn deploy', 'mvn release', 'gradle publish', './gradlew publish', 'gradlew publish', 'mvn -s', 'mvn --settings', 'jshell'];
// git log/git diff are not allowed either (they would print the secret file from history/local edits).
// cat/type/head/tail/grep/sort are not allowed: the Read and Grep tools do that, and they go through the guard hook.
const fmt = (l) => l.map((c) => `Bash(${c}:*)`).join(',');
module.exports = { SAFE, BAD, SAFE_SH: fmt(SAFE), BAD_SH: fmt(BAD) };
