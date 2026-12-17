/**
 * An authenticated participant (glossary: "Участник").
 *
 * The authorization middleware puts one of these on every authenticated
 * request; domain operations read it and check roles themselves. Verifying
 * Telegram initData and chat membership belongs to the Telegram-integration
 * slice and is not part of this type's contract.
 */
export interface Member {
  /** Telegram user id; matches users.telegram_user_id. */
  telegramUserId: number;
  /** Whether this member is an administrator (glossary: "Администратор"). */
  isAdmin: boolean;
}