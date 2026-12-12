'use strict';

// Sites (Google sign-in in particular) treat "Electron" in the user agent as an
// embedded browser and may refuse logins, so present a plain Chrome UA.
function chromeUserAgent() {
  const chrome = (process.versions.chrome || '140.0.0.0').split('.')[0] + '.0.0.0';
  let platform;
  if (process.platform === 'darwin') platform = 'Macintosh; Intel Mac OS X 10_15_7';
  else if (process.platform === 'win32') platform = 'Windows NT 10.0; Win64; x64';
  else platform = 'X11; Linux x86_64';
  return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${chrome} Safari/537.36`;
}

module.exports = { chromeUserAgent };
