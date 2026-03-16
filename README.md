# Keyquorum Autofill Extension

Official browser extension for Keyquorum Vault.
This extension enables secure autofill between supported browsers and the Keyquorum desktop application via a local encrypted bridge.
The extension never stores vault data itself. All secrets remain inside the Keyquorum desktop vault.

# Architecture

Keyquorum uses a local secure bridge model to connect the browser extension with the desktop vault.

        Browser Extension
                │
                │ Signed API (HMAC)
                ▼
        Local Bridge (127.0.0.1:8742)
                │
                ▼
        Keyquorum Desktop App
                │
                ▼
        Encrypted Vault

The bridge only listens on **localhost** and does not expose the vault API to external network interfaces.

This design ensures:

- vault secrets never leave the desktop vault
- browser extensions never hold decrypted vault data
- communication is authenticated and signed

## Security Model

Keyquorum uses **signed bridge authentication** between the browser extension and the local desktop bridge.
A shared bridge token is still required during pairing, but it is no longer intended to be used as a simple standalone authentication header in normal operation.
Communication between the browser extension and the bridge is restricted to **localhost** and verified using signed requests.
Each extension request includes:

    X-KQ-Ts
    X-KQ-Nonce
    X-KQ-Signature

The signature is derived using the paired token as the HMAC secret:

    HMAC-SHA256(
      method + "\n" +
      path + "\n" +
      timestamp + "\n" +
      nonce + "\n" +
      body_hash
    )

This means the token still exists, but it is used to **sign requests**, not just to identify the extension on its own.
The timestamp and nonce ensure requests cannot be replayed.

Benefits include:

   - replay protection
   - stronger request verification
   - prevention of token replay attacks
   - protection against unauthorised local requests

## Legacy vs Signed Authentication

Earlier versions of the bridge accepted a raw token header.
Legacy style

    X-KQ-Token: <token> 

The bridge trusted the token directly.
Signed authentication (current)
The extension still uses the token, but only as the secret key used to generate a request signature:

   " signature = HMAC(token, method + path + ts + nonce + body_hash) "

This means the token now acts as a signing secret, not a standalone authentication credential.

Benefits include:

   - replay protection
   - stronger request verification
   - prevention of token replay attacks
   - protection against unauthorised local requests


## Features

### Login Autofill

  Secure login autofill based on domain matching.
  
  /v1/query
  /v1/webfill
  /v1/card
  
  Strict site match is enforced.

### Webfill Profiles

Universal form autofill profiles for common personal data:

   - name
   - email
   - phone
   - address
   - organisation

   /v1/webfill

These are not site restricted.

### Payment Card Autofill

Autofill of stored payment card details.

   /v1/card
   - Supports:
   - Cardholder name
   - Card number
   - Expiry date
   - CVV

###  Inline Autofill Menu

Clicking a username/password field now shows an inline selector similar to major password managers.

#### Features:
   - quick login selection
   - password generator
   - save login
   - profile autofill
   - card autofill

### Password Generator

Password fields on:
   - registration pages
   - reset password pages
   - change password pages

will show:
   Generate Secure Password
Generated passwords can be automatically saved.
  
### Form Save Detection

The extension detects when credentials or payment details are entered and offers:

   Save to Keyquorum Vault

Supported forms:

   - login
   - registration
   - password reset
   - payment forms


## Security Behaviour

Vault Requirement
Autofill only works when the desktop vault is unlocked.


## CVV Autofill 

Future versions will support optional step-up verification:

- Windows Hello verification
- approval PIN
- configurable step-up authentication

## Recent Changes

### Signed Bridge Authentication

Legacy token-only bridge authentication compatibility mode has been removed.
Bridge now requires signed requests.

Benefits:
   - stronger authentication
   - replay protection
   - extension verification

## Webfill & Card Bridge Fix

Bridge endpoints were corrected:

   /v1/webfill
   /v1/card

to correctly read unlocked vault data.
Previously they could incorrectly return:

   locked: true

even when the vault was unlocked.


## Autofill UI Improvements

New inline autofill menu supports:

   - login selection
   - profile fill
   - card fill
   - password generator


## Registration Password Detection

Password generator now activates on:

   - register pages
   - forgot password pages
   - reset password pages
   - change password flows


## Bridge Stability Improvements

Bridge helpers updated to ensure:

   - proper header detection
   - category filtering
   - safe fallback logic

Helper utilities restored:

   _kq_strip_ws
   _kq_norm_header
   save_profile_from_bridge
   
## Development

To load unpacked in Chrome:

1. Open chrome://extensions
2. Enable Developer Mode
3. Click "Load unpacked"
4. Select the extension folder.

## Requirements

Requires Keyquorum Vault Desktop Application.
The desktop application must be running.

Bridge default:

   http://127.0.0.1:8742

## Planned Improvements
Windows Hello Verification
Future versions will support:

   - Windows Hello approval before sensitive autofill
   - CVV protection
   - optional approval cache

## Extension Hardening

Planned improvements include:
   
   - stricter origin enforcement
   - extension identity verification
   - bridge session isolation

## Autofill Improvements

Upcoming improvements:

   - smarter form detection   
   - improved card field matching
   - advanced password save heuristics

## License

GPL-3.0-or-later

