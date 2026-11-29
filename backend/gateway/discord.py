import asyncio
import os

import discord
from langchain_core.messages import HumanMessage

from agent.graph import graph
from db.database import PostgresDB
from utils import env_keys
from utils.logger import StructuredLogger


class DiscordGateway:
    def __init__(self, db: PostgresDB):
        self.logger = StructuredLogger("DiscordGateway")
        self.db = db
        intents = discord.Intents.default()
        intents.message_content = True
        intents.messages = True
        self.client = discord.Client(intents=intents)
        self._register_handlers()

    def _register_handlers(self):
        @self.client.event
        async def on_ready():
            self.logger.info("Discord Bot connected", bot_user=str(self.client.user))

        @self.client.event
        async def on_message(message: discord.Message):
            # Check if bot message or message from self
            if message.author == self.client.user or (hasattr(message.author, "bot") and message.author.bot):
                return

            self.logger.info("Received Discord message", channel_id=message.channel.id, author=str(message.author))
            if message.content.startswith("v."):
                try:
                    # T8: sync SQLAlchemy DB call off the gateway event loop.
                    conv_id = await asyncio.to_thread(
                        self.db.get_or_create_discord_conversation, message.channel.id
                    )
                    
                    # Hardcode "personal assistant" agent — ignore any database-defined agent
                    inputs = {
                        "messages": [HumanMessage(content=message.content)],
                        "telegram_chat_id": 0,
                        "db_conv_id": conv_id,
                        "relevant_memories": [],
                        "next_node": "",
                        "agent": "personal assistant"
                    }
                    
                    async with message.channel.typing():
                        res = await graph.ainvoke(inputs)
                    
                    assistant_reply = "I couldn't process that request."
                    if res.get("messages"):
                        assistant_reply = res["messages"][-1].content
                    
                    await message.channel.send(assistant_reply)
                    self.logger.info("Sent reply to Discord", channel_id=message.channel.id)
                except Exception as e:
                    self.logger.error("Error handling Discord message", error=str(e))

    async def start(self):
        token = os.getenv(env_keys.DISCORD_BOT_TOKEN)
        if not token or token == "your_discord_bot_token" or token == "mock_token":
            self.logger.warning("DISCORD_BOT_TOKEN is not set or is mock. Discord gateway will not start.")
            return
        self.logger.info("Starting Discord bot client...")
        await self.client.start(token)

    async def close(self):
        self.logger.info("Closing Discord bot client...")
        await self.client.close()
