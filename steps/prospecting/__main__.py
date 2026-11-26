import sys

from steps.prospecting.step import TASK, prospecting


def main() -> None:
    extra = " ".join(sys.argv[1:]).strip()
    print(prospecting.run(f"{TASK} {extra}".strip()))


if __name__ == "__main__":
    main()
