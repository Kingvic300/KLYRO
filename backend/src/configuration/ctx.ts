import { Inject } from '@nestjs/common'

/** The shared context (config, db, redis, chains, log, ...). Provided once by CoreModule. */
export const CTX = Symbol('klyro.ctx')
export const InjectCtx = () => Inject(CTX)
