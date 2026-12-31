/** The two files Apple and Google read on Klyro's domain before letting the iPhone and Android apps use its passkeys. */
import { Controller, Get, Header } from '@nestjs/common'
import type { Ctx } from '../configuration/context'
import { InjectCtx } from '../configuration/ctx'
import { notFound } from '../exception/errors'

@Controller('.well-known')
export class AppLinksController {
  constructor(@InjectCtx() private readonly ctx: Ctx) {}

  @Get('apple-app-site-association')
  @Header('Content-Type', 'application/json')
  @Header('Cache-Control', 'public, max-age=300')
  apple() {
    const apps = this.ctx.cfg.IOS_APP_IDS
    if (!apps.length) throw notFound('There is no iPhone app on this server.')
    return { webcredentials: { apps } }
  }

  @Get('assetlinks.json')
  @Header('Content-Type', 'application/json')
  @Header('Cache-Control', 'public, max-age=300')
  android() {
    const { ANDROID_PACKAGE: name, ANDROID_CERT_SHA256: certs } = this.ctx.cfg
    if (!name || !certs.length) throw notFound('There is no Android app on this server.')
    return [{ relation: ['delegate_permission/common.get_login_creds'], target: { namespace: 'android_app', package_name: name, sha256_cert_fingerprints: certs } }]
  }
}
