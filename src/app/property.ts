/*
  Author: Runor Ewhro
  description: the app's identity and hosts: its hosts, its discord, google and turnstile settings, and its links,
               read by the site, the server (services/app, through @app/property), the operator tools and features
               such as the leaderboard. plain values only, so node imports it without a build step.
*/

export const APP_NAME = 'thewuwacalculator'

// the hosts the app is served on: production, the beta with every feature on, and the staging copy
export const APP_HOSTS = {
  canonical: 'thewuwacalculator.com',
  beta: 'beta.thewuwacalculator.com',
  staging: 'lb-staging.thewuwacalculator.com',
} as const

export type AppHost = keyof typeof APP_HOSTS

export const originOf = (host: AppHost): string => `https://${APP_HOSTS[host]}`

// the page the server sends a person back to after a sign-in, a discord connect or the start of acting, when no page
// asked for one
export const APP_HOME_PATH = '/leaderboard'

// the app's discord server: updates, maintenance notices, and help
export const APP_DISCORD = {
  invite: 'https://discord.gg/wNaauhE4uH',
  // the name on a member's profile beside the roles the app grants through linked roles
  linkedRolesPlatform: APP_NAME,
} as const

// the app's google oauth client, shared by drive sync and sign-in; VITE_GOOGLE_CLIENT_ID overrides it in a local build
export const APP_GOOGLE = {
  clientId: '309991415986-jhmb0m80e3j5erkvfvbl7dsvt7na9btf.apps.googleusercontent.com',
  driveScopes: [
    'https://www.googleapis.com/auth/drive.appdata',
    'https://www.googleapis.com/auth/userinfo.profile',
    'https://www.googleapis.com/auth/userinfo.email',
  ],
} as const

// the bot check before submits, card logins and reports. the site key is VITE_TURNSTILE_SITE_KEY; a dev build without
// one uses cloudflare's always-passing test key
export const APP_TURNSTILE = {
  script: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit',
  testKey: '1x00000000000000000000AA',
} as const

// where to find and support the app, in the order the home page lists them
export const APP_LINKS = [
  { name: 'Discord', to: APP_DISCORD.invite },
  { name: 'Ko-fi', to: 'https://ko-fi.com/ssjrunor' },
] as const

export const APP_KOFI = APP_LINKS[1].to
