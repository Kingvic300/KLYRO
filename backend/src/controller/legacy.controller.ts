import { All, Controller } from '@nestjs/common'
import { ApiError } from '../exception/errors'

/** Root paths from before /v1. They only say where things moved. Served last. */
@Controller()
export class LegacyController {
  @All(['ngn/*rest', 'offramp/*rest'])
  naira() {
    throw new ApiError(503, 'not_configured', 'Naira rails are not configured on this deployment. They live under /v1.')
  }

  @All('auth/email/*rest')
  email() {
    throw new ApiError(410, 'not_found', 'Moved to /v1/auth/email/* (session required).')
  }

  @All('guardians/*rest')
  guardians() {
    throw new ApiError(410, 'not_found', 'Moved to /v1/guardians/email (session required).')
  }
}
