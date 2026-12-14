import assert from 'node:assert/strict';
import {createHmac, randomBytes} from 'node:crypto';

export const operatorClient = 'sigil-p11-operator-browser';
export const operatorRealm = 'sigil-p11-operator';
const role = 'staging-status-reader';
const newSecret = () => randomBytes(32).toString('hex');

export function operatorFixture(origin) {
  const clientSecret = newSecret();
  const people = ['operator-reader', 'operator-without-role'].map((username, index) => ({
    username, password: newSecret(), otp: newSecret(), roles: index ? [] : [role],
  }));
  const realm = {
    realm: operatorRealm, enabled: true, registrationAllowed: false, resetPasswordAllowed: false, sslRequired: 'all',
    browserFlow: 'Sigil operator MFA',
    authenticatorConfig: [{alias: 'Sigil operator ACR 2', config: {'loa-condition-level': '2', 'loa-max-age': '0'}}],
    authenticationFlows: [{
      alias: 'Sigil operator MFA', providerId: 'basic-flow', topLevel: true, builtIn: false,
      authenticationExecutions: [
        {authenticator: 'auth-username-password-form', requirement: 'REQUIRED', priority: 10, authenticatorFlow: false},
        {flowAlias: 'Sigil operator second factor', requirement: 'CONDITIONAL', priority: 20, authenticatorFlow: true},
      ],
    }, {
      alias: 'Sigil operator second factor', providerId: 'basic-flow', topLevel: false, builtIn: false,
      authenticationExecutions: [
        {authenticator: 'conditional-level-of-authentication', authenticatorConfig: 'Sigil operator ACR 2', requirement: 'REQUIRED',
          priority: 10, authenticatorFlow: false},
        {authenticator: 'auth-otp-form', requirement: 'REQUIRED', priority: 20, authenticatorFlow: false},
      ],
    }],
    roles: {realm: [{name: role}]},
    clients: [{clientId: operatorClient, secret: clientSecret, protocol: 'openid-connect', publicClient: false,
      standardFlowEnabled: true, implicitFlowEnabled: false, directAccessGrantsEnabled: false, serviceAccountsEnabled: false,
      redirectUris: [origin + '/staging-operator/callback'], attributes: {'pkce.code.challenge.method': 'S256'},
      protocolMappers: [{name: 'Sigil operator role', protocol: 'openid-connect', protocolMapper: 'oidc-usermodel-realm-role-mapper',
        config: {'claim.name': 'sigil_operator_roles', 'jsonType.label': 'String', 'id.token.claim': 'true', multivalued: 'true'}}],
    }],
    users: people.map(({username, password, otp, roles}) => ({username, realmRoles: roles, enabled: true, emailVerified: true,
      email: username + '@example.invalid', firstName: 'Synthetic', lastName: 'Operator',
      credentials: [{type: 'password', value: password, temporary: false}, {
        type: 'otp', userLabel: 'Synthetic TOTP', secretData: JSON.stringify({value: otp}),
        credentialData: JSON.stringify({subType: 'totp', digits: 6, counter: 0, period: 30, algorithm: 'HmacSHA1'}),
      }],
    })),
  };
  return {realm, clientSecret, people};
}

function totp(secret, time = Date.now()) {
  const frame = Buffer.alloc(8);
  frame.writeBigUInt64BE(BigInt(Math.floor(time / 30000)));
  const mac = createHmac('sha1', secret).update(frame).digest();
  return String((mac.readUInt32BE(mac[mac.length - 1] & 15) & 0x7fffffff) % 1000000).padStart(6, '0');
}

export async function verifyOperatorBrowser(browser, origin, operatorIssuer, people) {
  for (const [index, person] of people.entries()) {
    const context = await browser.newContext({ignoreHTTPSErrors: true});
    try {
      await context.route('**/*', route => {
        const target = new URL(route.request().url());
        return target.origin === origin || target.origin === new URL(operatorIssuer).origin ? route.continue() : route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(12000);
      await page.goto(origin + '/staging-operator');
      await page.getByRole('button', {name: 'Authenticate for staging status'}).click();
      assert.ok(page.url().startsWith(operatorIssuer + '/'));
      await page.locator('#username').fill(person.username);
      await page.locator('#password').fill(person.password);
      await page.locator('#kc-login').click();
      const otpField = page.locator('#otp');
      await otpField.waitFor();
      assert.ok(page.url().startsWith(operatorIssuer + '/'), 'password alone must keep the browser at Keycloak');
      const timestamp = Date.now();
      const deniedCodes = [-30000, 0, 30000].map(offset => totp(person.otp, timestamp + offset));
      const invalid = ['000000', '000001', '000002', '000003'].find(code => !deniedCodes.includes(code));
      await otpField.fill(invalid);
      await otpField.press('Enter');
      await otpField.waitFor();
      assert.ok(page.url().startsWith(operatorIssuer + '/'), 'incorrect second factor must not complete authentication');
      const callback = page.waitForResponse(response => {
        const url = new URL(response.url());
        return url.origin === origin && url.pathname === '/staging-operator/callback';
      });
      await otpField.fill(totp(person.otp));
      await otpField.press('Enter');
      const response = await callback;
      assert.equal(response.status(), index ? 403 : 200, 'only the explicit reader role authorizes staging status');
      assert.deepEqual(await response.json(), index ? {error: 'operator_access_denied'} : {scope: 'staging_status', backgroundMonitoring: 'off'});
      assert.equal((await context.cookies(origin)).some(cookie => cookie.name.startsWith('__Host-sigil-')), false);
      const replay = await page.reload();
      assert.equal(replay.status(), 403, 'callback does not grant a reusable session');
      assert.equal((await context.request.get(origin + '/cloud/api/watches')).status(), 401, 'operator has no tenant session');
    } finally {await context.close();}
  }
  console.log('P11 operator staging: mandatory and invalid TOTP, role allow/deny, callback replay and absent tenant session passed.');
}
