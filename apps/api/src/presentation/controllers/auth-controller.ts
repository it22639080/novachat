import type { Request, Response } from "express";
import {
  forgotPasswordSchema,
  loginSchema,
  registerSchema,
  resetPasswordSchema,
  switchTenantSchema,
  verifyEmailSchema
} from "@novachat/shared-types";
import { AuthService } from "../../application/services/auth-service.js";
import { unauthorized } from "../../shared/errors/app-error.js";
import { clearAuthCookies, setAuthCookies, authCookieNames } from "../../shared/http/cookies.js";
import { sendSuccess } from "../../shared/http/api-response.js";

const authService = new AuthService();

function requestMeta(req: Request) {
  return {
    ipAddress: req.ip,
    userAgent: req.header("user-agent")
  };
}

export class AuthController {
  async register(req: Request, res: Response) {
    const result = await authService.register(registerSchema.parse(req.body), requestMeta(req));
    setAuthCookies(res, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      tenantId: result.activeTenant.id
    });
    sendSuccess(res, {
      user: result.user,
      activeTenant: result.activeTenant,
      emailVerificationRequired: result.emailVerificationRequired,
      emailDelivery: result.emailDelivery,
      accountStatus: result.accountStatus,
      verificationToken: result.verificationToken
    }, 201);
  }

  async verifyEmail(req: Request, res: Response) {
    const result = await authService.verifyEmail(verifyEmailSchema.parse(req.body), requestMeta(req));
    sendSuccess(res, {
      emailVerified: true,
      user: result.user,
      tenants: result.tenants
    });
  }

  async login(req: Request, res: Response) {
    const result = await authService.login(loginSchema.parse(req.body), requestMeta(req));
    setAuthCookies(res, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      tenantId: null
    });
    sendSuccess(res, {
      user: result.user,
      tenants: result.tenants
    });
  }

  async logout(req: Request, res: Response) {
    const refreshToken = req.cookies?.[authCookieNames.refreshToken] as string | undefined;
    await authService.logout(refreshToken);
    clearAuthCookies(res);
    sendSuccess(res, { loggedOut: true });
  }

  async refresh(req: Request, res: Response) {
    const refreshToken = req.cookies?.[authCookieNames.refreshToken] as string | undefined;
    const selectedTenantId = req.cookies?.[authCookieNames.tenantId] as string | undefined;
    const result = await authService.refresh(refreshToken, requestMeta(req), selectedTenantId);
    setAuthCookies(res, {
      accessToken: result.accessToken,
      refreshToken: result.refreshToken,
      tenantId: result.activeTenant?.id ?? null
    });
    sendSuccess(res, { user: result.user, tenants: result.tenants, activeTenant: result.activeTenant });
  }

  async resendVerification(req: Request, res: Response) {
    const result = await authService.resendVerification(forgotPasswordSchema.parse(req.body));
    sendSuccess(res, { message: "If this account needs verification, a new link will be emailed. Please wait one minute before requesting another.", ...result });
  }

  async forgotPassword(req: Request, res: Response) {
    const result = await authService.forgotPassword(forgotPasswordSchema.parse(req.body));
    sendSuccess(res, {
      message: "If an account exists, password reset instructions will be sent.",
      resetToken: result.resetToken
    });
  }

  async resetPassword(req: Request, res: Response) {
    await authService.resetPassword(resetPasswordSchema.parse(req.body));
    clearAuthCookies(res);
    sendSuccess(res, { passwordReset: true });
  }

  async me(req: Request, res: Response) {
    if (!req.user) {
      throw unauthorized();
    }

    const result = await authService.me(req.user.id);
    const activeTenant = req.tenant
      ? (result.tenants.find((tenant) => tenant.id === req.tenant?.id) ?? null)
      : null;

    sendSuccess(res, {
      ...result,
      activeTenant
    });
  }

  async switchTenant(req: Request, res: Response) {
    if (!req.user) {
      throw unauthorized();
    }

    const result = await authService.switchTenant(
      req.user.id,
      switchTenantSchema.parse(req.body),
      requestMeta(req)
    );
    setAuthCookies(res, { accessToken: result.accessToken, tenantId: result.activeTenant.id });
    sendSuccess(res, {
      user: result.user,
      activeTenant: result.activeTenant
    });
  }
}
