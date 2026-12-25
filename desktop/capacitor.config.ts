import type { CapacitorConfig } from '@capacitor/cli';

const config: CapacitorConfig = {
  appId: 'com.wangcontrol.desktop',
  appName: 'WANG Control',
  webDir: 'dist',
  server: {
    // http://localhost is a Chromium Secure Context (WebCrypto, WebCodecs, WebRTC, getUserMedia all work!)
    // while permitting direct plain ws:// LAN/Public IPv4/IPv6 connections and http://127.0.0.1 tunnel iframes
    // with zero Mixed-Content blocks.
    androidScheme: 'http',
    hostname: 'localhost',
    cleartext: true,
    allowNavigation: ['127.0.0.1'],
  },
  android: {
    allowMixedContent: true,
    backgroundColor: '#0b1120',
  },
  ios: {
    backgroundColor: '#0b1120',
    contentInset: 'never',
    scrollEnabled: false,
    allowsLinkPreview: false,
    limitsNavigationsToAppBoundDomains: false,
  },
};

export default config;
