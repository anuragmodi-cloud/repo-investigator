import asyncio
from dotenv import load_dotenv

from claude_agent_sdk import ClaudeAgentOptions, query

load_dotenv()


async def main():
    options = ClaudeAgentOptions(
        model="claude-sonnet-4-6",
        allowed_tools=["Read", "Glob", "Grep"],
        max_turns=20,
        env={"CLAUDE_CODE_MAX_RETRIES": "3"},
    )

    async for message in query(
        prompt="""
        Inspect the current repository.

        Tell me:
        1. What files exist?
        2. What programming language appears to be used?
        3. What are the major modules?
        4. What appears to be the application's entry point?

        Do not modify any files.
        """,
        options=options,
    ):
        print(message)


if __name__ == "__main__":
    asyncio.run(main())
