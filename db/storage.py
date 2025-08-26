from scraper.models import User, Relationship

class Storage:
    """Abstract interface for storing users and relationships."""

    def insert_user(self, user: User):
        raise NotImplementedError("insert_user must be implemented by a subclass")

    def insert_relationship(self, rel: Relationship):
        raise NotImplementedError("insert_relationship must be implemented by a subclass")
