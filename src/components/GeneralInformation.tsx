import { Button } from '@astryxdesign/core/Button'
import { Card } from '@astryxdesign/core/Card'
import { Center } from '@astryxdesign/core/Center'
import { Divider } from '@astryxdesign/core/Divider'
import { Heading, Text } from '@astryxdesign/core/Text'
import { VStack } from '@astryxdesign/core/Layout'
import { Icon } from '@astryxdesign/core/Icon'
import { HeartIcon } from '@heroicons/react/24/outline'

type Props = { onBack: () => void }

export function GeneralInformation({ onBack }: Props) {
  return (
    <Center axis="both" padding={4} minHeight="100vh" role="main">
      <VStack gap={5} hAlign="stretch" width="100%" maxWidth="44rem">
        <VStack gap={2} hAlign="start">
          <Icon icon={HeartIcon} size="lg" color="accent" />
          <Heading level={1}>General health information</Heading>
          <Text color="secondary">
            General information only. It cannot diagnose you and it does not recommend where to go for your symptoms.
            A clinician who examines you is the only one who can do that.
          </Text>
        </VStack>

        <Card padding={6} elevation="low">
          <VStack gap={5} hAlign="stretch">
            <VStack gap={2} hAlign="stretch">
              <Heading level={2}>Get emergency help now if you have</Heading>
              <Text>• Chest pain or pressure, especially spreading to the arm or jaw</Text>
              <Text>• Serious trouble breathing or blue lips</Text>
              <Text>• Fainting, or sudden weakness or trouble speaking on one side</Text>
              <Text>• Heavy bleeding that does not stop with pressure</Text>
              <Text>• A severe allergic reaction, such as swelling of the face or throat</Text>
              <Text>• Sudden confusion, or a seizure that does not stop</Text>
              <Text color="secondary">If any of these apply, seek emergency care immediately. Do not wait in a queue.</Text>
            </VStack>

            <Divider />

            <VStack gap={2} hAlign="stretch">
              <Heading level={2}>Fever</Heading>
              <Text>Rest and drink fluids. Fever with stiff neck, rash, confusion or difficulty breathing needs urgent assessment.</Text>
              <Text color="secondary">Very young infants, pregnant people and people with weak immunity should seek care sooner.</Text>
            </VStack>

            <Divider />

            <VStack gap={2} hAlign="stretch">
              <Heading level={2}>Dehydration</Heading>
              <Text>Dry mouth, dark urine, dizziness on standing and little urination are signs. Small, frequent sips of water or an oral rehydration drink help.</Text>
              <Text color="secondary">Seek care if you cannot keep fluids down or feel very drowsy or confused.</Text>
            </VStack>

            <Divider />

            <VStack gap={2} hAlign="stretch">
              <Heading level={2}>When to see a clinician soon</Heading>
              <Text>Symptoms that are getting worse, lasting more than a few days, or worrying you are worth having checked, even if they do not feel like an emergency.</Text>
            </VStack>

            <Divider />

            <VStack gap={2} hAlign="stretch">
              <Heading level={2}>Medicines</Heading>
              <Text>Follow the label or the instructions from your prescriber. A pharmacist can advise on interactions, missed doses and side effects.</Text>
            </VStack>

            <Text color="secondary">
              This information is general and reviewed for plain-language clarity. It does not replace an examination.
            </Text>
          </VStack>
        </Card>

        <Button label="Back to sign in" variant="secondary" onClick={onBack} />
      </VStack>
    </Center>
  )
}
