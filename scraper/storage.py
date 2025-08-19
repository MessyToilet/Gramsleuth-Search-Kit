from .models import User, Relationship

class Storage:
    def insert_user(self, user: User):
        raise NotImplementedError

    def insert_relationship(self, rel: Relationship):
        raise NotImplementedError
