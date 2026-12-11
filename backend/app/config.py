"""Settings loaded from environment. Never hardcode secrets."""
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    ENV: str = "development"
    SECRET_KEY: str
    API_BASE_URL: str = "http://localhost:8000"
    SITE_URL: str = "http://localhost:5500"

    DATABASE_URL: str

    BKASH_MODE: str = "sandbox"
    BKASH_APP_KEY: str = ""
    BKASH_APP_SECRET: str = ""
    BKASH_USERNAME: str = ""
    BKASH_PASSWORD: str = ""
    BKASH_WEBHOOK_SECRET: str = ""
    MERCHANT_ACCOUNTS: str = ""

    S3_ENDPOINT: str = ""
    S3_BUCKET: str = ""
    S3_ACCESS_KEY: str = ""
    S3_SECRET_KEY: str = ""
    SIGNED_URL_TTL: int = 300

    SMTP_HOST: str = ""
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASSWORD: str = ""
    MAIL_FROM: str = "noreply@reliancelegal.bd"

    @property
    def merchant_accounts(self) -> set[str]:
        return {a.strip() for a in self.MERCHANT_ACCOUNTS.split(",") if a.strip()}


settings = Settings()
