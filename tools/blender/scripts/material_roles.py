import re


def material_role(name):
    return re.sub(r"\.[0-9]{3,}$", "", name)
