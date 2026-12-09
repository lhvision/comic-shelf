/**
 * @file auth.ts
 * @description 身份认证与权限状态领域 API 模块（Authentication & Authorization Module）。
 *
 * 职责：
 * 1. 提供服务健康探测与鉴权需求检查；
 * 2. 处理馆长主密码登录、访客通行证认领、会话注销；
 * 3. 获取当前会话权限状态与角色识别。
 */

import { request, type RequestOptions } from '../core/http'
import type {
  AuthStatus,
  ClaimGuestPassPayload,
  DirectPassPayload,
  DirectPassResponse,
  LoginResult,
} from '@/types'

export const MIN_GUEST_PIN_LENGTH = 4
export const MAX_GUEST_PIN_LENGTH = 6
export const MAX_GUEST_NICKNAME_LENGTH = 20
export const GUEST_PIN_PATTERN = `[0-9]{${MIN_GUEST_PIN_LENGTH},${MAX_GUEST_PIN_LENGTH}}`
export const MIN_DIRECT_PASS_TTL_SECONDS = 60
export const MAX_DIRECT_PASS_TTL_SECONDS = 7 * 24 * 60 * 60

/**
 * 探测后端服务健康状态及是否开启了鉴权保护
 *
 * @param options 可选的请求配置（如取消信号、超时等）
 * @returns 包含 `ok: boolean` 与 `auth_required?: boolean` 的健康响应
 */
export async function health(
  options?: RequestOptions,
): Promise<{ ok: boolean; auth_required?: boolean }> {
  return request<{ ok: boolean; auth_required?: boolean }>(
    '/health',
    { signal: options?.signal },
    options,
  )
}

/**
 * 获取当前登录用户的权限与角色状态
 *
 * @param options 可选的请求配置
 * @returns 当前认证状态对象（含 role, expires_at, authenticated 等）
 */
export async function authStatus(options?: RequestOptions): Promise<AuthStatus> {
  return request<AuthStatus>('/auth/status', { signal: options?.signal }, options)
}

/**
 * 提交馆长主密码或访客凭证以完成登录鉴权
 *
 * @param secret 馆长主密码或通行证 Token
 * @param pin 可选的二级 PIN 码
 * @param username 可选的用户名
 * @returns 登录结果（馆长与单本直达经 HttpOnly Cookie 建立会话，`token` 为空串；常规访客返回漫游口令）
 */
export async function login(secret: string, pin?: string, username?: string): Promise<LoginResult> {
  return request<LoginResult>(
    '/auth/login',
    {
      method: 'POST',
      body: JSON.stringify({ secret, pin, username }),
    },
    { skipUnauthorizedHook: true },
  )
}

/**
 * 认领并激活指定的访客通行证
 *
 * @param payload 通行证认领载荷（含 pass_code / pass_id 等）
 * @returns 登录结果，包含已鉴权的访客会话凭证
 */
export async function claimPass(payload: ClaimGuestPassPayload): Promise<LoginResult> {
  return request<LoginResult>(
    '/auth/claim',
    {
      method: 'POST',
      body: JSON.stringify(payload),
    },
    { skipUnauthorizedHook: true },
  )
}

/**
 * 注销当前登录会话
 *
 * @param token 可选的显式凭证（在客户端先清空存储后再通知服务端吊销会话时透传）
 * @returns 操作结果 `{ ok: boolean }`
 */
export async function logout(token?: string): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(
    '/auth/logout',
    {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : undefined,
    },
    { skipUnauthorizedHook: true },
  )
}

/**
 * 签发单本沙箱临时直达阅读通行证（Single-Book Sandbox）
 *
 * @param payload 单本直达通行证载荷（包含 source, source_id, page_index, ttl_seconds）
 * @param options 可选的请求配置
 * @returns 签发的临时直达凭证与直达 URL
 */
export async function createDirectPass(
  payload: DirectPassPayload,
  options?: RequestOptions,
): Promise<DirectPassResponse> {
  return request<DirectPassResponse>(
    '/auth/direct-pass',
    {
      method: 'POST',
      body: JSON.stringify(payload),
      signal: options?.signal,
    },
    options,
  )
}
